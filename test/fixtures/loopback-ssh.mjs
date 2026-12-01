import { generateKeyPairSync } from 'node:crypto'
import { once } from 'node:events'
import ssh2 from 'ssh2'

const { Server, utils } = ssh2
export const newFixtureKey = () => generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey
  .export({ format: 'pem', type: 'pkcs1' })
const key = newFixtureKey()

export async function startLoopbackSsh({ hostKey = key, port = 0, privateKey, sftp } = {}) {
  const host = '127.0.0.1'
  const username = 'fixture'
  const password = 'fixture-local-only'
  const marker = 'M0_LOOPBACK_SSH'
  const allowedKey = privateKey && utils.parseKey(privateKey)
  const clients = new Set()
  const terminalEvents = []
  let authenticationAttempts = 0
  const server = new Server({ hostKeys: [hostKey] }, (client) => {
    clients.add(client)
    client.on('error', () => {})
    client.once('close', () => clients.delete(client))
    client.on('authentication', (context) => {
      authenticationAttempts++
      if (!allowedKey && context.method === 'password' && context.username === username &&
          context.password === password) {
        context.accept()
      } else if (allowedKey && context.method === 'publickey' && context.username === username &&
          allowedKey.getPublicSSH().equals(context.key.data) &&
          (!context.signature || allowedKey.verify(context.blob, context.signature, context.hashAlgo) === true)) {
        context.accept()
      } else {
        context.reject([allowedKey ? 'publickey' : 'password'])
      }
    })
    client.once('ready', () => {
      client.on('session', (accept) => {
        const session = accept()
        if (sftp) session.on('sftp', (acceptSftp) => sftp.attach(acceptSftp()))
        session.on('pty', (acceptPty, rejectPty, dimensions) => {
          terminalEvents.push({ event: 'pty', dimensions })
          acceptPty?.()
        })
        session.on('window-change', (acceptWindow, rejectWindow, dimensions) => {
          terminalEvents.push({ event: 'resize', dimensions })
          acceptWindow?.()
        })
        session.on('shell', (acceptShell) => {
          const stream = acceptShell()
          const message = Buffer.from('共享终端\r\n')
          stream.write(message.subarray(0, 2))
          stream.write(message.subarray(2))
          stream.on('data', (input) => {
            terminalEvents.push({ event: 'input', input: Buffer.from(input) })
            // Model the line ending a conventional PTY returns for Enter, without decoding UTF-8 chunks.
            const echo = input.includes(13)
              ? Buffer.from(input.toString('latin1').replaceAll('\r', '\r\n'), 'latin1')
              : input
            stream.write(echo)
          })
        })
        session.on('exec', (acceptExec, rejectExec, info) => {
          if (!['fixture-marker', 'fixture-fail', 'fixture-signal', 'fixture-wait', 'fixture-large'].includes(info.command)) {
            rejectExec()
            return
          }
          const stream = acceptExec()
          if (info.command === 'fixture-wait') return
          if (info.command === 'fixture-large') stream.write(Buffer.alloc(384 * 1024, 'A'))
          stream.write(marker + '\n')
          if (info.command === 'fixture-fail') stream.stderr.write('fixture diagnostic\n')
          stream.exit(info.command === 'fixture-fail' ? 23 : info.command === 'fixture-signal' ? 'TERM' : 0)
          stream.end()
        })
      })
    })
  })
  server.listen(port, host)
  await once(server, 'listening')
  return {
    host, port: server.address().port, username, password, marker,
    get authenticationAttempts() { return authenticationAttempts },
    terminalEvents,
    disconnect() {
      for (const client of clients) client.end()
    },
    async close() {
      for (const client of clients) client.end()
      await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
    },
  }
}
