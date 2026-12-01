import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { HostStore } from '../plugins/codex-ssh-tunnel/core/host-store.mjs'
import { openAuthorizedConnection } from '../plugins/codex-ssh-tunnel/core/ssh-connection.mjs'
import { WindowsSecrets } from '../plugins/codex-ssh-tunnel/core/windows-secrets.mjs'
import { newFixtureKey, startLoopbackSsh } from './fixtures/loopback-ssh.mjs'

test('host key confirmation gates real SSH authentication and changed host keys stop before auth', {
  timeout: 15000,
}, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'codex-ssh-trust-'))
  const storePath = join(dir, 'hosts.sqlite')
  const projectRoot = join(dir, 'A')
  const identityFile = join(dir, 'fixture.pem')
  const privateKey = newFixtureKey()
  await Promise.all([mkdir(projectRoot), writeFile(identityFile, privateKey)])
  let store = new HostStore(storePath)
  let fixture = await startLoopbackSsh({ privateKey })
  t.after(async () => {
    await fixture.close()
    store.close()
    await rm(dir, { recursive: true, force: true })
  })
  const secrets = new WindowsSecrets()
  const id = store.saveHost({
    name: 'Loopback test', host: fixture.host, port: fixture.port, username: fixture.username, identityFile,
  })
  const connect = (lease = store.connection(projectRoot, id)) =>
    openAuthorizedConnection({ store, secrets, lease, timeout: 2500 })

  store.grant(projectRoot, id)
  await assert.rejects(connect, { code: 'HOST_KEY_UNCONFIRMED' })
  assert.equal(fixture.authenticationAttempts, 0)
  const first = store.pendingFingerprints()[0]
  assert.equal(store.declineFingerprint(first.id), true)
  await assert.rejects(connect, { code: 'HOST_KEY_UNCONFIRMED' })
  assert.equal(fixture.authenticationAttempts, 0)
  const accepted = store.pendingFingerprints()[0]
  assert.notEqual(accepted.id, first.id)
  assert.equal(accepted.fingerprint, first.fingerprint)
  store.confirmFingerprint(accepted.id, accepted.fingerprint)

  store.close()
  store = new HostStore(storePath)
  const validLease = store.connection(projectRoot, id)
  const client = await connect(validLease)
  const closed = once(client, 'close')
  client.end()
  await closed
  assert.ok(fixture.authenticationAttempts > 0)

  const port = fixture.port
  await fixture.close()
  fixture = await startLoopbackSsh({ port, privateKey, hostKey: newFixtureKey() })
  await assert.rejects(() => connect(validLease), { code: 'HOST_KEY_CHANGED' })
  assert.equal(fixture.authenticationAttempts, 0)
  const changed = store.pendingFingerprints()[0]
  assert.equal(changed.previousFingerprint, first.fingerprint)
  assert.notEqual(changed.fingerprint, first.fingerprint)
  store.revoke(projectRoot, id)
  await assert.rejects(() => connect(validLease), { code: 'HOST_NOT_AUTHORIZED' })
  assert.equal(fixture.authenticationAttempts, 0)
  assert.deepEqual(store.pendingFingerprints(), [])
})

test('a damaged protected credential is rejected before opening an SSH connection', {
  skip: process.platform !== 'win32', timeout: 15000,
}, async (t) => {
  const fixture = await startLoopbackSsh()
  const store = new HostStore(':memory:')
  t.after(async () => {
    store.close()
    await fixture.close()
  })
  const id = store.saveHost({
    name: 'Loopback password', host: fixture.host, port: fixture.port,
    username: fixture.username, authMethod: 'password',
  }, Buffer.from('damaged credential fixture'))
  store.grant(tmpdir(), id)
  const lease = store.connection(tmpdir(), id)
  await assert.rejects(() => openAuthorizedConnection({ store, secrets: new WindowsSecrets(), lease }), {
    code: 'SECRET_UNAVAILABLE',
  })
  assert.equal(fixture.authenticationAttempts, 0)
  assert.deepEqual(store.pendingFingerprints(), [])
})
