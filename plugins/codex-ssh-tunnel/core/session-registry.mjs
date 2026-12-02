import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { openAuthorizedConnection, SshConnectionError } from './ssh-connection.mjs'
import { runSshExec } from './ssh-exec.mjs'
import { TerminalOutput } from './terminal-output.mjs'

const maxSessions = 32
const idleSessionMs = 15 * 60 * 1000
const reconnectDelays = [250, 1000, 2500]
const defaultSize = { cols: 80, rows: 24, width: 0, height: 0 }

export class SessionRegistry {
  #records = new Map()
  #pendingReuse = new Map()
  #store
  #secrets
  #connect

  constructor({ store, secrets, connect = openAuthorizedConnection }) {
    this.#store = store
    this.#secrets = secrets
    this.#connect = connect
  }

  list(projectRoot) {
    this.revalidate()
    return [...this.#records.values()].filter((record) => record.lease.projectRoot === projectRoot)
      .map(describe)
  }

  get size() {
    return this.#records.size
  }

  countForHost(hostId) {
    this.revalidate()
    let count = 0
    for (const record of this.#records.values()) {
      if (record.lease.id === hostId) count++
    }
    return count
  }

  async create(projectRoot, { hostId, mode = 'reuse', sftp = true }, signal) {
    signal?.throwIfAborted()
    if (!['reuse', 'new', 'existing'].includes(mode)) throw new SshConnectionError('INVALID_SESSION_MODE')
    if (typeof sftp !== 'boolean') throw new SshConnectionError('INVALID_SFTP_OPTION')
    const lease = this.#store.connection(projectRoot, hostId)
    const reuseKey = `${lease.token}:${sftp}`
    if (mode !== 'new') {
      this.revalidate()
      const authorized = [...this.#records.values()].filter((record) => record.lease.token === lease.token &&
        record.lease.version === lease.version && record.state === 'connected')
      const existing = authorized.find((record) => record.sftp === sftp)
      if (existing) {
        existing.lastUsedAt = Date.now()
        return { ...describe(existing), reused: true }
      }
      if (mode === 'existing') {
        if (authorized.length > 0) throw new SshConnectionError('SSH_SESSION_CAPABILITY_MISMATCH')
        throw new SshConnectionError('SSH_SESSION_NOT_FOUND')
      }
      const pending = this.#pendingReuse.get(reuseKey)
      if (pending) {
        const record = await pending
        signal?.throwIfAborted()
        this.#store.recheck(record.lease)
        return { ...describe(record), reused: true }
      }
    }
    if (this.#records.size >= maxSessions) throw new SshConnectionError('SSH_SESSION_LIMIT')
    const record = {
      id: randomUUID(),
      lease: { id: lease.id, projectRoot, token: lease.token, version: lease.version },
      sftp,
      createdAt: Date.now(),
      lastUsedAt: Date.now(),
      state: 'connecting',
      controller: new AbortController(),
      generation: 0,
      retry: 0,
      size: { ...defaultSize },
      output: new TerminalOutput(),
      terminal: 'idle',
    }
    this.#records.set(record.id, record)
    const connect = this.#attach(record, lease, signal)
    if (mode === 'reuse') this.#pendingReuse.set(reuseKey, connect)
    try {
      await connect
      return { ...describe(record), reused: false }
    } catch (error) {
      this.#remove(record, error)
      throw error
    } finally {
      if (mode === 'reuse' && this.#pendingReuse.get(reuseKey) === connect) {
        this.#pendingReuse.delete(reuseKey)
      }
    }
  }

  close(projectRoot, { sessionId }) {
    const record = this.#record(projectRoot, sessionId)
    this.#remove(record, new SshConnectionError('SSH_SESSION_CLOSED'))
    return { closed: true }
  }

  async exec(projectRoot, { sessionId, command, timeoutMs }, signal) {
    const record = this.#record(projectRoot, sessionId)
    const result = await runSshExec(this.#activeClient(record), command, {
      timeoutMs,
      signal: operationSignal(record.controller.signal, signal),
    })
    this.#assertAuthorized(record)
    return result
  }

  assertSftp(projectRoot, sessionId) {
    const record = this.#record(projectRoot, sessionId)
    if (!record.sftp) throw new SshConnectionError('SFTP_DISABLED')
    return record
  }

  async useSftp(projectRoot, sessionId, execute, signal) {
    const record = this.assertSftp(projectRoot, sessionId)
    const client = this.#activeClient(record)
    const active = operationSignal(record.controller.signal, signal)
    const recheck = () => {
      this.#assertAuthorized(record)
      active.throwIfAborted()
      if (record.client !== client) throw new SshConnectionError('SSH_DISCONNECTED')
    }
    const sftp = await openSftp(client, active)
    sftp.on('error', () => {})
    const abort = () => sftp.end()
    active.addEventListener('abort', abort, { once: true })
    try {
      recheck()
      const result = await execute(sftp, active, recheck, record.lease.id)
      recheck()
      return result
    } finally {
      active.removeEventListener('abort', abort)
      sftp.end()
    }
  }

  async read(projectRoot, { sessionId, cursor = 0, generation, maxBytes = 128 * 1024 }, signal) {
    const record = this.#record(projectRoot, sessionId)
    if (!Number.isSafeInteger(cursor) || cursor < 0 || !Number.isInteger(maxBytes) ||
        maxBytes < 4 || maxBytes > 256 * 1024) {
      throw new SshConnectionError('INVALID_TERMINAL_CURSOR')
    }
    if (record.state === 'connected' && record.terminal === 'idle') await this.#shell(record)
    signal?.throwIfAborted()
    this.#assertAuthorized(record)
    const reset = generation !== undefined && generation !== record.generation
    return { ...describe(record), ...record.output.read(reset ? 0 : cursor, maxBytes), reset }
  }

  async send(projectRoot, { sessionId, input }, signal) {
    if (typeof input !== 'string' || !input.length || Buffer.byteLength(input) > 64 * 1024) {
      throw new SshConnectionError('INVALID_TERMINAL_INPUT')
    }
    const record = this.#record(projectRoot, sessionId)
    const shell = await this.#shell(record)
    const abort = operationSignal(record.controller.signal, signal)
    abort.throwIfAborted()
    this.#assertAuthorized(record)
    await writeInput(shell, input, abort)
    this.#assertAuthorized(record)
    return { acceptedBytes: Buffer.byteLength(input) }
  }

  async resize(projectRoot, { sessionId, cols, rows, width = 0, height = 0 }, signal) {
    if (!validDimension(cols, 1, 500) || !validDimension(rows, 1, 300) ||
        !validDimension(width, 0, 16384) || !validDimension(height, 0, 16384)) {
      throw new SshConnectionError('INVALID_TERMINAL_SIZE')
    }
    const record = this.#record(projectRoot, sessionId)
    record.size = { cols, rows, width, height }
    const shell = await this.#shell(record)
    signal?.throwIfAborted()
    this.#assertAuthorized(record)
    shell.setWindow(rows, cols, height, width)
    return { cols, rows, width, height }
  }

  revalidate(now = Date.now()) {
    for (const record of this.#records.values()) {
      if (now - record.lastUsedAt >= idleSessionMs) {
        this.#remove(record, new SshConnectionError('SSH_SESSION_IDLE'))
        continue
      }
      try {
        this.#assertAuthorized(record)
      } catch {
        // Revoked records are removed by the authorization check.
      }
    }
  }

  closeAll() {
    for (const record of this.#records.values()) {
      this.#remove(record, new SshConnectionError('SSH_SERVICE_STOPPED'))
    }
  }

  #record(projectRoot, sessionId) {
    const record = this.#records.get(sessionId)
    if (!record || record.lease.projectRoot !== projectRoot) throw new SshConnectionError('SSH_SESSION_NOT_FOUND')
    this.#assertAuthorized(record)
    record.lastUsedAt = Date.now()
    return record
  }

  #assertAuthorized(record) {
    try {
      this.#store.recheck(record.lease)
    } catch (error) {
      this.#remove(record, error)
      throw error
    }
  }

  #remove(record, reason) {
    this.#records.delete(record.id)
    record.controller.abort(reason)
    record.state = 'closed'
    record.client?.destroy()
    record.client = undefined
  }

  #activeClient(record) {
    if (record.client && record.state === 'connected') return record.client
    throw new SshConnectionError(record.state === 'reconnecting' ? 'SSH_RECONNECTING' : 'SSH_DISCONNECTED')
  }

  async #attach(record, lease, signal) {
    const activeSignal = operationSignal(record.controller.signal, signal)
    const client = await this.#connect({
      store: this.#store, secrets: this.#secrets, lease, signal: activeSignal,
    })
    try {
      activeSignal.throwIfAborted()
      this.#assertAuthorized(record)
    } catch (error) {
      client.destroy()
      throw error
    }
    record.client = client
    record.state = 'connected'
    record.retry = 0
    record.generation++
    if (record.generation > 1) {
      record.output = new TerminalOutput()
      record.terminal = 'idle'
      record.terminalExit = undefined
    }
    const onDrop = () => {
      if (record.client !== client) return
      record.client = undefined
      record.shell = undefined
      record.shellPromise = undefined
      record.output.end()
      if (record.controller.signal.aborted) return
      record.state = 'reconnecting'
      client.destroy()
      void this.#reconnect(record)
    }
    client.once('error', onDrop)
    client.once('end', onDrop)
    client.once('close', onDrop)
    return record
  }

  async #reconnect(record) {
    const signal = record.controller.signal
    for (const [index, wait] of reconnectDelays.entries()) {
      record.retry = index + 1
      try {
        await delay(wait, undefined, { signal })
        const lease = this.#store.recheck(record.lease)
        await this.#attach(record, lease)
        return
      } catch (error) {
        if (signal.aborted) return
        if (['HOST_NOT_AUTHORIZED', 'HOST_AUTHORIZATION_CHANGED'].includes(error.code)) {
          this.#remove(record, error)
          return
        }
        if (['HOST_KEY_CHANGED', 'HOST_KEY_UNCONFIRMED', 'SECRET_UNAVAILABLE',
          'SSH_AUTHENTICATION_FAILED'].includes(error.code)) break
      }
    }
    record.state = 'disconnected'
  }

  async #shell(record) {
    const client = this.#activeClient(record)
    if (record.shell) return record.shell
    if (record.terminal === 'exited') throw new SshConnectionError('SSH_TERMINAL_EXITED')
    if (!record.shellPromise) {
      const generation = record.generation
      const output = record.output
      const opened = openShell(client, record.size, record.controller.signal).then((channel) => {
        if (record.client !== client || record.controller.signal.aborted) {
          channel.close()
          throw new SshConnectionError('SSH_DISCONNECTED')
        }
        record.shell = channel
        record.terminal = 'open'
        channel.on('data', (chunk) => output.write(chunk))
        channel.stderr.on('data', (chunk) => output.write(chunk))
        channel.on('error', () => {})
        channel.once('close', (code, exitSignal) => {
          output.end()
          if (record.generation !== generation || record.client !== client) return
          record.shell = undefined
          record.terminal = 'exited'
          record.terminalExit = {
            exitCode: Number.isInteger(code) ? code : null,
            signal: typeof exitSignal === 'string' ? exitSignal : null,
          }
        })
        return channel
      })
      record.shellPromise = opened
      void opened.finally(() => {
        if (record.shellPromise === opened) record.shellPromise = undefined
      }).catch(() => {})
    }
    return await record.shellPromise
  }
}

function describe(record) {
  return {
    id: record.id, hostId: record.lease.id, state: record.state, sftp: record.sftp, createdAt: record.createdAt,
    generation: record.generation, reconnectAttempt: record.retry,
    terminal: record.terminal, terminalExit: record.terminalExit ?? null, ...record.size,
  }
}

function operationSignal(lifetime, signal) {
  return signal ? AbortSignal.any([lifetime, signal]) : lifetime
}

function openSftp(client, signal) {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    let settled = false
    const abort = () => complete(signal.reason)
    function complete(error, channel) {
      if (settled) {
        channel?.end()
        return
      }
      settled = true
      signal.removeEventListener('abort', abort)
      if (error) reject(error)
      else resolve(channel)
    }
    signal.addEventListener('abort', abort, { once: true })
    try {
      client.sftp((error, channel) => complete(error && new SshConnectionError('SFTP_CHANNEL_FAILED'), channel))
    } catch { complete(new SshConnectionError('SFTP_CHANNEL_FAILED')) }
  })
}

function validDimension(value, min, max) {
  return Number.isInteger(value) && value >= min && value <= max
}

function openShell(client, size, signal) {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    let settled = false
    const finish = (error, channel) => {
      if (settled) {
        channel?.close()
        return
      }
      settled = true
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
      client.off('close', onDisconnect)
      if (error) reject(error)
      else resolve(channel)
    }
    const onAbort = () => finish(signal.reason)
    const onDisconnect = () => finish(new SshConnectionError('SSH_DISCONNECTED'))
    const timer = setTimeout(() => finish(new SshConnectionError('SSH_TERMINAL_TIMEOUT')), 8000)
    signal.addEventListener('abort', onAbort, { once: true })
    client.once('close', onDisconnect)
    try {
      client.shell({ term: 'xterm-256color', ...size }, (error, channel) =>
        finish(error ? new SshConnectionError('SSH_TERMINAL_REJECTED') : null, channel))
    } catch {
      onDisconnect()
    }
  })
}

function writeInput(channel, input, signal) {
  return new Promise((resolve, reject) => {
    const finish = (error) => {
      signal.removeEventListener('abort', onAbort)
      channel.off('close', onClose)
      if (error) reject(error)
      else resolve()
    }
    const onClose = () => finish(new SshConnectionError('SSH_TERMINAL_CLOSED'))
    const onAbort = () => finish(signal.reason)
    signal.addEventListener('abort', onAbort, { once: true })
    channel.once('close', onClose)
    try {
      channel.write(input, (error) => finish(error ? new SshConnectionError('SSH_TERMINAL_INPUT_FAILED') : null))
    } catch {
      finish(new SshConnectionError('SSH_TERMINAL_INPUT_FAILED'))
    }
  })
}
