import { spawn } from 'node:child_process'
import { isAbsolute } from 'node:path'
import { createInterface } from 'node:readline'

const threadIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function hostThreadId(meta) {
  const id = meta?.threadId
  return typeof id === 'string' && threadIdPattern.test(id) ? id : null
}

export async function readHostCwd(threadId, codexExecutable = 'codex') {
  const child = spawn(codexExecutable, ['app-server', '--listen', 'stdio://'], {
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
        clientInfo: { name: 'codex_ssh_tunnel', version: '0.1.0' },
      } })
    })
  } finally {
    lines.close()
    child.kill()
  }
}
