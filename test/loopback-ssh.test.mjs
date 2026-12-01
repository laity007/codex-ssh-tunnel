import assert from 'node:assert/strict'
import { once } from 'node:events'
import test from 'node:test'
import ssh2 from 'ssh2'
import { startLoopbackSsh } from './fixtures/loopback-ssh.mjs'

test('loopback SSH fixture authenticates and returns the protocol marker', { timeout: 5000 }, async (t) => {
  const fixture = await startLoopbackSsh()
  const client = new ssh2.Client()
  t.after(async () => {
    client.end()
    await fixture.close()
  })
  client.connect({
    host: fixture.host, port: fixture.port, username: fixture.username, password: fixture.password,
  })
  await once(client, 'ready')
  const channel = await new Promise((resolve, reject) => client.exec('fixture-marker', (error, stream) => {
    if (error) reject(error)
    else resolve(stream)
  }))
  const chunks = []
  channel.on('data', (chunk) => chunks.push(chunk))
  const [code, signal] = await once(channel, 'close')
  assert.equal(code, 0)
  assert.equal(signal, undefined)
  assert.equal(Buffer.concat(chunks).toString('utf8'), fixture.marker + '\n')
})
