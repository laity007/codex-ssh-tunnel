import { spawn } from 'node:child_process'
import { readdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, relative, sep } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { canonicalDirectory } from './local-storage.mjs'

const threadIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function hostThreadId(meta) {
  const id = meta?.threadId
  return typeof id === 'string' && threadIdPattern.test(id) ? id : null
}

export const sandboxStateCapability = 'codex/sandbox-state'

export function supportsDraftProject(clientInfo) {
  if (clientInfo?.name !== 'codex-mcp-client' || typeof clientInfo.version !== 'string') return false
  const version = /^(\d+)\.(\d+)\.(\d+)(?:-(alpha|beta|rc)\.(\d+)(?:\.(\d+))?)?$/.exec(clientInfo.version)
  if (!version) return false
  const [, major, minor, patch, phase, prerelease, revision = 0] = version
  if (Number(major) > 0 || Number(minor) > 171) return true
  if (Number(minor) < 171) return false
  if (Number(patch) > 0 || phase !== 'alpha') return true
  // Earlier clients have not been verified to replace the caller's metadata on app tool calls.
  return Number(prerelease) > 13 || (Number(prerelease) === 13 && Number(revision) >= 2)
}

export function hostDraftCwd(meta, draftProjectSupported) {
  if (!draftProjectSupported || !hostThreadId(meta)) return undefined
  const uri = meta[sandboxStateCapability]?.sandboxCwd
  const launcher = meta['codex/sandbox-launcher']?.codexExecutable
  // The host installs both aliases and the launcher only for a verified local stdio peer.
  if (typeof uri !== 'string' || !uri.startsWith('file://') || uri !== meta['codex/sandbox-state-meta']?.sandboxCwd ||
      typeof launcher !== 'string' || !isAbsolute(launcher)) return undefined
  try {
    const url = new URL(uri)
    if (url.protocol !== 'file:' || url.search || url.hash) return undefined
    return fileURLToPath(url)
  } catch {
    return undefined
  }
}

export class HostContextError extends Error {
  constructor(code) {
    super(code)
    this.code = code
  }
}

export async function readHostCwd(threadId, executable) {
  const reader = new CodexThreadReader()
  try {
    return await reader.read(threadId, executable)
  } finally {
    reader.close()
  }
}

export async function resolveHostProject(threadId, executable, { lookup = readHostCwd, draftCwd } = {}) {
  let cwd
  let isDraft = false
  try {
    cwd = await lookup(threadId, executable)
  } catch (error) {
    if (error.code !== 'HOST_CHAT_NOT_SAVED' || !draftCwd) throw error
    cwd = draftCwd
    isDraft = true
  }
  return { root: await canonicalDirectory(cwd), isDraft }
}

async function resolveReaderExecutable(executable) {
  if (process.platform !== 'win32' || !isAbsolute(executable)) return executable
  const binRoot = join(homedir(), 'AppData', 'Local', 'OpenAI', 'Codex', 'bin')
  const [revision, name, extra] = relative(binRoot, executable).split(sep)
  if (extra !== undefined || name?.toLowerCase() !== 'codex.exe' || !/^[a-f0-9]+$/i.test(revision)) {
    return executable
  }
  try {
    await stat(executable)
    return executable
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }

  // Desktop updates can remove a revision while its path is still saved.
  // Codex need not be on the MCP process's PATH.
  const entries = await readdir(binRoot, { withFileTypes: true }).catch((error) => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  const candidates = await Promise.all(entries
    .filter((entry) => entry.isDirectory() && /^[a-f0-9]+$/i.test(entry.name))
    .map(async (entry) => {
      const path = join(binRoot, entry.name, 'codex.exe')
      try {
        const metadata = await stat(path)
        if (metadata.isFile()) return { path, modified: metadata.mtimeMs }
      } catch (error) {
        if (error.code !== 'ENOENT') throw error
      }
    }))
  return candidates.filter(Boolean).sort((a, b) => b.modified - a.modified)[0]?.path ?? 'codex'
}

export class CodexThreadReader {
  #connection

  async read(threadId, executable = process.env.CODEX_SSH_TUNNEL_RUNTIME_CODEX || 'codex') {
    executable = await resolveReaderExecutable(executable)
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
      return thread.cwd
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
    child.stdin.destroy()
    child.stdout.destroy()
    child.kill()
    child.unref()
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
    clientInfo: { name: 'codex_ssh_tunnel', version: '0.3.1' },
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
