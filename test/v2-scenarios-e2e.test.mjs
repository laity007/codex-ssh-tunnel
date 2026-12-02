import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import test from 'node:test'
import { createBrokerOperations } from '../plugins/codex-ssh-tunnel/core/broker-operations.mjs'
import { HostStore } from '../plugins/codex-ssh-tunnel/core/host-store.mjs'
import { SessionRegistry } from '../plugins/codex-ssh-tunnel/core/session-registry.mjs'
import { openAuthorizedConnection } from '../plugins/codex-ssh-tunnel/core/ssh-connection.mjs'
import { newFixtureKey, startLoopbackSsh } from './fixtures/loopback-ssh.mjs'
import { createSftpFixture } from './fixtures/sftp-fixture.mjs'

const threadA1 = '00000000-0000-4000-8000-000000000101'
const threadA2 = '00000000-0000-4000-8000-000000000102'
const threadB = '00000000-0000-4000-8000-000000000201'
const threadC = '00000000-0000-4000-8000-000000000301'
const digest = (buf) => createHash('sha256').update(buf).digest('hex')

test('V2 Scenarios 1, 3, 4, 5: A(3)/B(1 overlap)/C(0) isolation, mid-transfer revoke keeping B alive, endpoint reset, and untrusted arg defense', {
  timeout: 25000,
}, async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'codex-ssh-v2-e2e-'))
  const pA = join(scratch, 'projA')
  const pB = join(scratch, 'projB')
  const pC = join(scratch, 'projC')
  const keyFile = join(scratch, 'fixture.pem')
  const privateKey = newFixtureKey()
  await Promise.all([mkdir(pA), mkdir(pB), mkdir(pC), writeFile(keyFile, privateKey)])
  const [rootA, rootB, rootC] = await Promise.all([realpath(pA), realpath(pB), realpath(pC)])

  const remote = createSftpFixture({ readDelay: 12 })
  const fix1 = await startLoopbackSsh({ privateKey, sftp: remote })
  const fix2 = await startLoopbackSsh({ privateKey })
  const fix3 = await startLoopbackSsh({ privateKey })
  const store = new HostStore(':memory:')
  const sessions = new SessionRegistry({ store })
  t.after(async () => {
    sessions.closeAll()
    await Promise.all([fix1.close(), fix2.close(), fix3.close()])
    store.close()
    await rm(scratch, { recursive: true, force: true })
  })

  const h1 = store.saveHost({ name: 'Overlap-1', host: fix1.host, port: fix1.port, username: fix1.username, identityFile: keyFile })
  const h2 = store.saveHost({ name: 'OnlyA-2', host: fix2.host, port: fix2.port, username: fix2.username, identityFile: keyFile })
  const h3 = store.saveHost({ name: 'OnlyA-3', host: fix3.host, port: fix3.port, username: fix3.username, identityFile: keyFile })

  // A gets 3 hosts, B gets 1 overlapping host (h1), C gets 0
  store.grant(rootA, h1)
  store.grant(rootA, h2)
  store.grant(rootA, h3)
  store.grant(rootB, h1)
  for (const [root, hid] of [[rootA, h1], [rootA, h2], [rootA, h3]]) {
    await assert.rejects(() => openAuthorizedConnection({ store, lease: store.connection(root, hid) }), { code: 'HOST_KEY_UNCONFIRMED' })
    const pf = store.pendingFingerprints()[0]
    store.confirmFingerprint(pf.id, pf.fingerprint)
  }

  let cwdMap = { [threadA1]: pA, [threadA2]: pA, [threadB]: pB, [threadC]: pC }
  const dispatch = createBrokerOperations({
    store,
    sessions,
    lookup: (tid) => cwdMap[tid],
    nativeDialog: async () => ({ status: 'CANCELLED' }),
  })
  const call = (tid, method, args = {}) => dispatch({ method, threadId: tid, args }, new AbortController().signal)

  // Scenario 1 + 5: A->B->C->A and spoofed client args cannot escape project isolation
  assert.equal((await call(threadA1, 'list_hosts')).hosts.length, 3)
  assert.deepEqual((await call(threadB, 'list_hosts', { projectRoot: rootA })).hosts.map((h) => h.id), [h1])
  assert.deepEqual((await call(threadC, 'list_hosts')).hosts, [])
  assert.equal((await call(threadA1, 'workbench_snapshot')).hosts.filter((h) => h.grantedToCurrent).length, 3)
  assert.equal((await call(threadB, 'workbench_snapshot')).hosts.filter((h) => h.grantedToCurrent).length, 1)
  assert.equal((await call(threadC, 'workbench_snapshot')).hosts.filter((h) => h.grantedToCurrent).length, 0)

  const testArgs = { hostId: h1, expectedEndpointVersion: store.hostImpact(h1).endpointVersion }
  assert.deepEqual(await call(threadA1, 'inspect_host_connection', testArgs), { status: 'CONNECTED', authorized: true })
  assert.deepEqual(await call(threadC, 'inspect_host_connection', testArgs), { status: 'SSH_HOST_REACHABLE', authorized: false })
  assert.deepEqual((await call(threadC, 'list_hosts')).hosts, [])
  assert.deepEqual((await call(threadA1, 'list_sessions')).sessions, [])
  const expectedFingerprint = store.hostImpact(h3).fingerprint
  const differentFingerprint = 'SHA256:' + 'A'.repeat(43)
  store.confirmHostFingerprint(h3, store.hostImpact(h3).endpointVersion, differentFingerprint)
  const changedHost = { hostId: h3, expectedEndpointVersion: store.hostImpact(h3).endpointVersion }
  assert.deepEqual(await call(threadC, 'inspect_host_connection', changedHost), {
    status: 'HOST_KEY_CHANGED', authorized: false, fingerprint: expectedFingerprint, previousFingerprint: differentFingerprint,
  })
  assert.equal(store.pendingFingerprints().length, 0, 'No grant-less persistent fingerprint challenge')
  const authorizedChange = await call(threadA1, 'inspect_host_connection', changedHost)
  assert.equal(authorizedChange.status, 'HOST_KEY_CHANGED')
  assert.equal(authorizedChange.challengeId, store.pendingFingerprints()[0].id)
  assert.equal(store.hostImpact(h3).fingerprint, differentFingerprint)
  store.confirmFingerprint(authorizedChange.challengeId, expectedFingerprint)

  // A1 opens shared session, A2 reuses it, B & C cannot access it
  const sessA = await call(threadA1, 'create_session', { hostId: h1 })
  const sessB = await call(threadB, 'create_session', { hostId: h1 })
  assert.notEqual(sessA.id, sessB.id)
  const reusedByA2 = await call(threadA2, 'create_session', { hostId: h1 })
  assert.equal(reusedByA2.id, sessA.id)
  await assert.rejects(() => call(threadB, 'read_session', { sessionId: sessA.id }), { code: 'SSH_SESSION_NOT_FOUND' })
  await assert.rejects(() => call(threadC, 'exec', { sessionId: sessA.id, command: 'echo x' }), { code: 'SSH_SESSION_NOT_FOUND' })

  // Scenario 3 & 4: Start large download in A -> switch/revoke A's h1 mid-transfer -> A transfer aborts preserving old file, B keeps running!
  const originalBytes = randomBytes(16000)
  await writeFile(join(rootA, 'target.bin'), originalBytes)
  remote.set('/big.bin', randomBytes(384 * 1024))
  const tx = await call(threadA1, 'start_file_transfer', {
    sessionId: sessA.id, direction: 'download', localPath: 'target.bin', remotePath: '/big.bin', overwrite: true,
  })
  while ((await call(threadA1, 'file_transfer_status', { transferId: tx.id })).bytes === 0) await delay(15)

  store.revoke(rootA, h1)
  sessions.revalidate()
  while ((await call(threadA1, 'file_transfer_status', { transferId: tx.id })).state === 'running') await delay(20)
  const failedTx = await call(threadA1, 'file_transfer_status', { transferId: tx.id })
  assert.equal(failedTx.state, 'failed')
  assert.equal(digest(await readFile(join(rootA, 'target.bin'))), digest(originalBytes))
  assert.equal((await readdir(rootA)).some((n) => n.endsWith('.part')), false)

  // B's independent session on h1 continues uninterrupted!
  const bExec = await call(threadB, 'exec', { sessionId: sessB.id, command: 'fixture-marker' })
  assert.equal(bExec.success, true)

  // Endpoint change resets fingerprint & closes existing session for B too; must re-verify
  store.saveHost({ id: h1, name: 'Overlap-1', host: fix1.host, port: fix1.port + 0, username: 'other', identityFile: keyFile })
  sessions.revalidate()
  assert.deepEqual((await call(threadB, 'list_sessions')).sessions, [])
  assert.equal(store.listHosts(rootB)[0].trusted, false)

  // Global deleteHost cleans remaining grants across projects (h2 in A)
  assert.equal(store.deleteHost(h2), true)
  assert.equal((await call(threadA1, 'list_hosts')).hosts.some((h) => h.id === h2), false)
})
