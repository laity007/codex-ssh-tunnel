import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { HostStore } from '../plugins/codex-ssh-tunnel/core/host-store.mjs'

const fingerprint = (seed) => 'SHA256:' + createHash('sha256').update(seed).digest('base64').replace(/=$/, '')
const knownKey = fingerprint('fixture host key')
const rotatedKey = fingerprint('fixture replacement host key')

test('project grants and pinned host identity survive restart with secrets separated from summaries', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'codex-ssh-store-'))
  const path = join(dir, 'hosts.sqlite')
  const projectA = join(dir, 'project-A')
  const projectB = join(dir, 'project-B')
  let store = new HostStore(path)
  t.after(async () => {
    store.close()
    await rm(dir, { recursive: true, force: true })
  })
  const hostInput = { name: 'Fixture', host: '127.0.0.1', port: 2222, username: 'tester',
    identityFile: join(dir, 'demo_key') }
  const encrypted = new Uint8Array([3, 11, 23, 45])
  const id = store.saveHost(hostInput, encrypted)
  store.grant(projectA, id)
  store.grant(projectA, id)
  assert.deepEqual(store.listGrants(id), [projectA])
  assert.deepEqual(store.listHosts(projectB), [])
  assert.throws(() => store.connection(projectB, id), { code: 'HOST_NOT_AUTHORIZED' })
  assert.deepEqual(store.listHosts(projectA), [{
    id, name: 'Fixture', host: '127.0.0.1', port: 2222, username: 'tester', authMethod: 'key', trusted: false,
  }])
  const original = store.connection(projectA, id)
  assert.deepEqual(original.secret, encrypted)
  const first = store.observeFingerprint(original, knownKey)
  assert.equal(first.status, 'HOST_KEY_UNCONFIRMED')
  assert.deepEqual(store.observeFingerprint(original, knownKey), first)
  assert.throws(() => store.confirmFingerprint(first.challengeId, rotatedKey), {
    code: 'FINGERPRINT_CHALLENGE_UNAVAILABLE',
  })
  assert.equal(store.pendingFingerprints()[0].previousFingerprint, null)
  store.confirmFingerprint(first.challengeId, knownKey)
  assert.throws(() => store.recheck(original), { code: 'HOST_AUTHORIZATION_CHANGED' })
  store.close()
  store = new HostStore(path)
  assert.equal(store.listHosts(projectA)[0].trusted, true)
  assert.deepEqual(store.pendingFingerprints(), [])
  const pinned = store.connection(projectA, id)
  assert.equal(pinned.fingerprint, knownKey)
  assert.deepEqual(pinned.secret, encrypted)
  assert.deepEqual(store.observeFingerprint(pinned, knownKey), { status: 'TRUSTED' })

  const rotated = store.observeFingerprint(pinned, rotatedKey)
  assert.equal(rotated.status, 'HOST_KEY_CHANGED')
  assert.equal(store.pendingFingerprints()[0].previousFingerprint, knownKey)
  assert.equal(store.declineFingerprint(rotated.challengeId), true)
  assert.throws(() => store.confirmFingerprint(rotated.challengeId, rotatedKey), {
    code: 'FINGERPRINT_CHALLENGE_UNAVAILABLE',
  })
  assert.equal(store.connection(projectA, id).fingerprint, knownKey)

  store.saveHost({ ...hostInput, id, name: 'Fixture renamed' })
  assert.equal(store.recheck(pinned).fingerprint, knownKey)
  const staleChallenge = store.observeFingerprint(pinned, rotatedKey)
  store.saveHost({ ...hostInput, id, port: 2223 })
  assert.throws(() => store.recheck(pinned), { code: 'HOST_AUTHORIZATION_CHANGED' })
  assert.throws(() => store.confirmFingerprint(staleChallenge.challengeId, rotatedKey), {
    code: 'FINGERPRINT_CHALLENGE_UNAVAILABLE',
  })
  assert.equal(store.listHosts(projectA)[0].trusted, false)
})

test('schema v1 migration preserves a saved host, trust and project grant', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'codex-ssh-migration-'))
  const path = join(dir, 'hosts.sqlite')
  let store = new HostStore(path)
  t.after(async () => {
    store.close()
    await rm(dir, { recursive: true, force: true })
  })
  const hostId = store.saveHost({
    name: 'Preserved fixture', host: '127.0.0.1', username: 'test', identityFile: join(dir, 'key'),
  })
  store.grant(dir, hostId)
  const pending = store.observeFingerprint(store.connection(dir, hostId), knownKey)
  store.confirmFingerprint(pending.challengeId, knownKey)
  store.close()
  const old = new DatabaseSync(path)
  old.exec('DROP TABLE settings; PRAGMA user_version = 1')
  old.close()
  store = new HostStore(path)
  assert.equal(store.listHosts(dir)[0].trusted, true)
  assert.equal(store.connection(dir, hostId).fingerprint, knownKey)
  store.setCodexExecutable(join(dir, 'codex-fixture.exe'))
  assert.equal(store.getCodexExecutable(), join(dir, 'codex-fixture.exe'))
})

test('revocation invalidates prior tokens and challenges across open store connections', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'codex-ssh-store-'))
  const path = join(dir, 'hosts.sqlite')
  const writer = new HostStore(path)
  const reader = new HostStore(path)
  t.after(async () => {
    reader.close()
    writer.close()
    await rm(dir, { recursive: true, force: true })
  })
  const project = join(dir, 'project')
  const id = writer.saveHost({
    name: 'Fixture', host: '127.0.0.1', username: 'test', identityFile: join(dir, 'demo_key'),
  })
  writer.grant(project, id)
  const lease = reader.connection(project, id)
  const pending = reader.observeFingerprint(lease, knownKey)
  assert.equal(writer.revoke(project, id), true)
  assert.throws(() => reader.recheck(lease), { code: 'HOST_NOT_AUTHORIZED' })
  writer.grant(project, id)
  assert.throws(() => reader.recheck(lease), { code: 'HOST_AUTHORIZATION_CHANGED' })
  assert.throws(() => writer.confirmFingerprint(pending.challengeId, knownKey), {
    code: 'FINGERPRINT_CHALLENGE_UNAVAILABLE',
  })
  const fresh = reader.connection(project, id)
  const expired = reader.observeFingerprint(fresh, knownKey, 1000)
  assert.throws(() => writer.confirmFingerprint(expired.challengeId, knownKey, 301000), {
    code: 'FINGERPRINT_CHALLENGE_UNAVAILABLE',
  })
  assert.equal(writer.deleteHost(id), true)
  assert.deepEqual(reader.listGrants(id), [])
  assert.deepEqual(reader.listHosts(project), [])
})
