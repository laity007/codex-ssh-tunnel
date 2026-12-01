import { SshConnectionError } from './ssh-connection.mjs'

const maxCommandBytes = 128 * 1024
const maxOutputBytes = 256 * 1024

export function runSshExec(client, command, { timeoutMs = 30000, signal } = {}) {
  if (typeof command !== 'string' || !command.trim() ||
      Buffer.byteLength(command) > maxCommandBytes || command.includes('\0')) {
    throw new SshConnectionError('INVALID_SSH_COMMAND')
  }
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120000) {
    throw new SshConnectionError('INVALID_EXEC_TIMEOUT')
  }
  signal?.throwIfAborted()
  return new Promise((resolve, reject) => {
    const stdout = []
    const stderr = []
    let stream
    let held = 0
    let truncated = false
    let finished = false
    const timer = setTimeout(() => finish('timed_out'), timeoutMs)
    const onAbort = () => finish('cancelled')
    const onDisconnect = () => finish('disconnected')
    const collectInto = (output) => (chunk) => {
      const size = Math.min(maxOutputBytes - held, chunk.length)
      if (size > 0) output.push(Buffer.from(chunk.subarray(0, size)))
      held += size
      truncated ||= size !== chunk.length
    }
    function finish(status, code, exitSignal) {
      if (finished) return
      finished = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      client.off('close', onDisconnect)
      client.off('error', onDisconnect)
      if (status !== 'exited') stream?.close()
      const exitCode = Number.isInteger(code) ? code : null
      const marker = typeof exitSignal === 'string' && exitSignal ? exitSignal : null
      resolve({
        status: status === 'exited' && exitCode === null && marker === null ? 'unknown_exit' : status,
        exitCode, signal: marker, success: status === 'exited' && exitCode === 0 && marker === null, truncated,
        stdout: Buffer.concat(stdout).toString('utf8'), stderr: Buffer.concat(stderr).toString('utf8'),
      })
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    client.once('close', onDisconnect)
    client.once('error', onDisconnect)
    try {
      client.exec(command, (error, channel) => {
        if (finished) {
          channel?.close()
          return
        }
        if (error) {
          clearTimeout(timer)
          finished = true
          signal?.removeEventListener('abort', onAbort)
          client.off('close', onDisconnect)
          client.off('error', onDisconnect)
          reject(new SshConnectionError('SSH_EXEC_REJECTED'))
          return
        }
        stream = channel
        channel.on('data', collectInto(stdout))
        channel.stderr.on('data', collectInto(stderr))
        channel.once('error', onDisconnect)
        channel.once('close', (exitCode, exitSignal) => finish('exited', exitCode, exitSignal))
      })
    } catch {
      onDisconnect()
    }
  })
}
