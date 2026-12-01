import { generateKeyPairSync } from 'node:crypto'
import { once } from 'node:events'
import ssh2 from 'ssh2'

const { Server } = ssh2
const key = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey
  .export({ format: 'pem', type: 'pkcs1' })

export async function startLoopbackSsh() {
  const host = '127.0.0.1'
  const username = 'fixture'
  const password = 'fixture-local-only'
  const marker = 'M0_LOOPBACK_SSH'
  const clients = new Set()
  const server = new Server({ hostKeys: [key] }, (client) => {
    clients.add(client)
    client.on('error', () => {})
    client.once('close', () => clients.delete(client))
    client.on('authentication', (context) => {
      if (context.method === 'password' && context.username === username && context.password === password) {
        context.accept()
      } else {
        context.reject(['password'])
      }
    })
    client.once('ready', () => {
      client.on('session', (accept) => {
        accept().on('exec', (acceptExec, rejectExec, info) => {
          if (info.command !== 'fixture-marker') {
            rejectExec()
            return
          }
          const stream = acceptExec()
          stream.write(marker + '\n')
          stream.exit(0)
          stream.end()
        })
      })
    })
  })
  server.listen(0, host)
  await once(server, 'listening')
  return {
    host, port: server.address().port, username, password, marker,
    async close() {
      for (const client of clients) client.end()
      await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
    },
  }
}
