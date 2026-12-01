import { spawn } from 'node:child_process'
import { readFile, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { createInterface } from 'node:readline'

const threadIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const demoSessionId = 'm0-demo-session'
export const defaultConfig = join(homedir(), '.codex-ssh-tunnel', 'm0-fixtures.json')

async function readHostCwd(threadId, codexExecutable) {
  const codex = codexExecutable || process.env.CODEX_SSH_TUNNEL_PROBE_CODEX || 'codex'
  const child = spawn(codex, ['app-server', '--listen', 'stdio://'], {
    stdio: ['pipe', 'pipe', 'ignore'],
    windowsHide: true,
  })
  const lines = createInterface({ input: child.stdout })
  try {
    return await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Host lookup timed out')), 5000)
      timeout.unref()
      const settle = (error, cwd) => {
        clearTimeout(timeout)
        if (error) reject(error)
        else resolve(cwd)
      }
      const send = (message) => child.stdin.write(JSON.stringify(message) + '\n')
      child.once('error', settle)
      child.once('exit', () => settle(new Error('Host lookup exited')))
      child.stdin.on('error', settle)
      lines.on('line', (line) => {
        let message
        try {
          message = JSON.parse(line)
        } catch {
          settle(new Error('Invalid host response'))
          return
        }
        if (message.id === 1 && message.result) {
          send({ method: 'initialized' })
          send({ id: 2, method: 'thread/read', params: { threadId, includeTurns: false } })
        } else if (message.id === 2 || message.id === 1 && message.error) {
          const thread = message.result?.thread
          if (thread?.id !== threadId || typeof thread.cwd !== 'string' || !isAbsolute(thread.cwd)) {
            settle(new Error('Host did not resolve the thread'))
            return
          }
          settle(null, thread.cwd)
        }
      })
      send({ id: 1, method: 'initialize', params: {
        clientInfo: { name: 'codex_ssh_tunnel_probe', version: '0.1.0' },
      } })
    })
  } finally {
    lines.close()
    child.kill()
  }
}

export async function canonicalDirectory(path) {
  if (typeof path !== 'string' || !isAbsolute(path)) throw new Error('Expected an absolute directory')
  const canonical = await realpath(path)
  if (!(await stat(canonical)).isDirectory()) throw new Error('Expected an existing directory')
  return canonical
}

export async function projectContext(meta, {
  configPath = process.env.CODEX_SSH_TUNNEL_PROBE_CONFIG || defaultConfig,
  readCwd = readHostCwd,
} = {}) {
  const threadId = meta?.threadId
  if (typeof threadId !== 'string' || !threadIdPattern.test(threadId)) {
    return { status: 'HOST_THREAD_MISSING' }
  }

  let config
  try {
    config = JSON.parse(await readFile(configPath, 'utf8'))
    if (config?.version !== 1 || config.projectA === config.projectB ||
        config.codexExecutable !== undefined && !isAbsolute(config.codexExecutable)) {
      throw new Error('Invalid fixture file')
    }
  } catch {
    return { status: 'FIXTURES_NOT_CONFIGURED' }
  }

  let active
  let projectA
  let projectB
  try {
    [active, projectA, projectB] = await Promise.all([
      readCwd(threadId, config.codexExecutable).then(canonicalDirectory),
      canonicalDirectory(config.projectA),
      canonicalDirectory(config.projectB),
    ])
  } catch {
    return { status: 'HOST_PROJECT_UNAVAILABLE' }
  }

  if (projectA === projectB) return { status: 'FIXTURES_NOT_CONFIGURED' }
  if (active === projectA) return { status: 'AUTHORIZED', project: 'A' }
  if (active === projectB) return { status: 'PROJECT_NOT_AUTHORIZED', project: 'B' }
  return { status: 'PROJECT_NOT_AUTHORIZED' }
}
