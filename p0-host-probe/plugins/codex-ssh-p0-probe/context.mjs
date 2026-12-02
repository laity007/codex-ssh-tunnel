import { spawn } from 'node:child_process'
import { realpath, stat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { createInterface } from 'node:readline'

const threadIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function hostThreadId(meta) {
  const id = meta?.threadId
  return typeof id === 'string' && threadIdPattern.test(id) ? id : null
}

export async function canonicalDirectory(path) {
  if (typeof path !== 'string' || !isAbsolute(path)) throw new Error('Expected an absolute directory')
  const canonical = await realpath(path)
  if (!(await stat(canonical)).isDirectory()) throw new Error('Expected an existing directory')
  return canonical
}

export class HostContextError extends Error {
  constructor(code) {
    super(code)
    this.code = code
  }
}

export class CodexThreadReader {
  #connection

  async read(threadId, executable = 'codex') {
    if (this.#connection?.executable !== executable) this.close()
    this.#connection ??= launchReader(executable)
    const connection = this.#connection
    try {
      await connection.ready
      const result = await connection.request('thread/read', { threadId, includeTurns: false })
      const thread = result?.thread
      if (thread?.id !== threadId || typeof thread.cwd !== 'string' || !isAbsolute(thread.cwd)) {
        throw new Error('Host did not resolve the thread')
      }
      return { cwd: thread.cwd, name: thread.name ?? null, path: thread.path ?? null }
    } finally {
      if (connection.failed && this.#connection === connection) this.close()
    }
  }

  close() {
    this.#connection?.close()
    this.#connection = undefined
  }
}

function launchReader(executable) {
  const child = spawn(executable, ['app-server', '--listen', 'stdio://'], {
    stdio: ['pipe', 'pipe', 'ignore'],
    windowsHide: true,
  })
  const lines = createInterface({ input: child.stdout })
  const pending = new Map()
  let serial = 0
  let failure

  function stop(error) {
    if (failure) return
    failure = error
    for (const { reject, timer } of pending.values()) {
      clearTimeout(timer)
      reject(error)
    }
    pending.clear()
    lines.close()
    child.kill()
  }

  child.once('error', () => stop(new Error('Host lookup could not start')))
  child.once('exit', () => stop(new Error('Host lookup exited')))
  child.stdin.on('error', () => stop(new Error('Host lookup input was closed')))
  lines.on('line', (line) => {
    let message
    try {
      message = JSON.parse(line)
    } catch {
      stop(new Error('Invalid host response'))
      return
    }
    const request = pending.get(message.id)
    if (!request) return
    pending.delete(message.id)
    clearTimeout(request.timer)
    if (message.error) {
      const detail = typeof message.error.message === 'string' ? message.error.message : ''
      const missing = request.method === 'thread/read' &&
        /thread (?:not loaded|not found|has no saved (?:rollout|transcript))|no rollout found/i.test(detail)
      request.reject(new HostContextError(missing ? 'HOST_CHAT_NOT_SAVED' : 'HOST_PROJECT_UNAVAILABLE'))
    } else request.resolve(message.result)
  })

  const send = (message) => child.stdin.write(JSON.stringify(message) + '\n')
  function request(method, params) {
    if (failure) return Promise.reject(failure)
    if (pending.size >= 64) return Promise.reject(new Error('Host lookup is busy'))
    return new Promise((resolve, reject) => {
      const id = ++serial
      const timer = setTimeout(() => stop(new Error('Host lookup timed out')), 5000)
      timer.unref()
      pending.set(id, { resolve, reject, timer, method })
      send({ id, method, params })
    })
  }
  const ready = request('initialize', {
    clientInfo: { name: 'codex_ssh_p0_probe', version: '0.0.2-p0' },
  }).then(() => send({ method: 'initialized' }), (error) => {
    stop(error)
    throw error
  })
  return {
    executable, request, ready,
    get failed() { return Boolean(failure) },
    close: () => stop(new Error('Host lookup closed')),
  }
}
