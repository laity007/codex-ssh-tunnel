import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import test from 'node:test'
import { createBrokerOperations } from '../plugins/codex-ssh-tunnel/core/broker-operations.mjs'
import { HostStore } from '../plugins/codex-ssh-tunnel/core/host-store.mjs'
import { checkedProjectPath } from '../plugins/codex-ssh-tunnel/core/project-files.mjs'
import { openAuthorizedConnection } from '../plugins/codex-ssh-tunnel/core/ssh-connection.mjs'
import { SessionRegistry } from '../plugins/codex-ssh-tunnel/core/session-registry.mjs'
import { newFixtureKey, startLoopbackSsh } from './fixtures/loopback-ssh.mjs'
import { createSftpFixture } from './fixtures/sftp-fixture.mjs'

const threadA = '00000000-0000-4000-8000-000000000001'
const threadB = '00000000-0000-4000-8000-000000000002'
const digest = (value) => createHash('sha256').update(value).digest('hex')

test('project-relative paths reject traversal, Windows device paths and junctions', async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'codex-sftp-path-'))
  t.after(() => rm(scratch, { recursive: true, force: true }))
  const root = join(scratch, 'project')
  const outside = join(scratch, 'outside')
  await Promise.all([mkdir(root), mkdir(outside)])
  await symlink(outside, join(root, 'junction'), process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(() => checkedProjectPath(root, 'junction/file', { missing: true }),
    { code: 'LOCAL_LINK_UNSUPPORTED' })
  for (const path of ['../x', 'folder/../x', 'C:\\x', '\\?\\C:\\x', 'name:stream', 'COM1.txt', 'x.']) {
    await assert.rejects(() => checkedProjectPath(root, path, { missing: true }),
      { code: 'LOCAL_PATH_OUTSIDE_PROJECT' })
  }
})

test('authenticated SFTP operations round-trip bytes and preserve the old target on cancel and revoke', {
  timeout: 20000,
}, async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'codex-sftp-test-'))
  const folder = join(scratch, 'project')
  const other = join(scratch, 'other')
  await Promise.all([mkdir(folder), mkdir(other)])
  const root = await realpath(folder)
  const privateKey = newFixtureKey()
  const keyPath = join(scratch, 'key')
  await writeFile(keyPath, privateKey)
  const remote = createSftpFixture({ readDelay: 12 })
  const fixture = await startLoopbackSsh({ privateKey, sftp: remote })
  const store = new HostStore(':memory:')
  const sessions = new SessionRegistry({ store })
  t.after(async () => {
    sessions.closeAll()
    await fixture.close()
    store.close()
    await rm(scratch, { recursive: true, force: true })
  })
  const hostId = store.saveHost({
    name: 'SFTP fixture', host: fixture.host, username: fixture.username, port: fixture.port, identityFile: keyPath,
  })
  store.grant(root, hostId)
  await assert.rejects(() => openAuthorizedConnection({ store, lease: store.connection(root, hostId) }),
    { code: 'HOST_KEY_UNCONFIRMED' })
  const fingerprint = store.pendingFingerprints()[0]
  store.confirmFingerprint(fingerprint.id, fingerprint.fingerprint)
  let currentA = folder
  const dispatch = createBrokerOperations({
    store, sessions, lookup: (id) => id === threadA ? currentA : other,
  })
  const call = (method, args = {}, id = threadA) =>
    dispatch({ method, threadId: id, args }, new AbortController().signal)
  const { id: sessionId } = await call('create_session', { hostId })
  const sftp = (operation, args, id) => call('sftp_' + operation, { sessionId, ...args }, id)
  const binary = randomBytes(164000)
  await writeFile(join(root, '研究 报告.bin'), binary)
  await writeFile(join(root, 'empty'), Buffer.alloc(0))
  assert.equal((await call('list_project_files')).entries.length, 2)
  await sftp('mkdir', { remotePath: '/results' })
  const remotePath = '/results/研究 报告.bin'
  assert.equal((await sftp('upload', { localPath: '研究 报告.bin', remotePath })).bytes, binary.length)
  assert.equal((await sftp('stat', { remotePath })).size, binary.length)
  assert.equal((await sftp('download', { localPath: 'roundtrip.bin', remotePath })).bytes, binary.length)
  assert.equal(digest(await readFile(join(root, 'roundtrip.bin'))), digest(binary))
  await sftp('upload', { localPath: 'empty', remotePath: '/results/empty' })
  await sftp('download', { localPath: 'empty-copy', remotePath: '/results/empty' })
  assert.equal((await readFile(join(root, 'empty-copy'))).length, 0)
  await sftp('write_text', { remotePath: '/results/message.txt', text: '中文数据' })
  const preview = await sftp('read_text', { remotePath: '/results/message.txt', maxBytes: 7 })
  assert.equal(preview.text, '中文')
  assert.equal(preview.truncated, true)
  await sftp('rename', { remotePath: '/results/message.txt', newPath: '/results/renamed.txt' })
  const listing = await sftp('list', { remotePath: '/results', limit: 2 })
  assert.equal(listing.path, '/results')
  assert.equal(listing.entries.length, 2)
  assert.equal(listing.nextOffset, 2)
  await sftp('delete', { remotePath: '/results/renamed.txt' })
  await assert.rejects(() => sftp('stat', { remotePath: '/results/renamed.txt' }),
    { code: 'SFTP_NOT_FOUND' })
  await assert.rejects(() => sftp('download', { localPath: '../outside', remotePath }),
    { code: 'LOCAL_PATH_OUTSIDE_PROJECT' })
  await assert.rejects(() => sftp('list', { remotePath: '/' }, threadB), { code: 'SSH_SESSION_NOT_FOUND' })

  remote.set('/large', randomBytes(1024 * 1024))
  const args = { direction: 'download', sessionId, remotePath: '/large', localPath: 'roundtrip.bin', overwrite: true }
  const first = await call('start_file_transfer', args)
  const getStatus = (id, thread = threadA) => call('file_transfer_status', { transferId: id }, thread)
  await assert.rejects(() => getStatus(first.id, threadB), { code: 'SFTP_TRANSFER_NOT_FOUND' })
  await until(async () => (await getStatus(first.id)).bytes > 0)
  const alternate = (await call('create_session', { hostId, mode: 'new' })).id
  await assert.rejects(() => call('sftp_download', { ...args, sessionId: alternate }),
    { code: 'SFTP_TARGET_BUSY' })
  await call('cancel_file_transfer', { transferId: first.id })
  await until(async () => (await getStatus(first.id)).state === 'cancelled')
  assert.equal(digest(await readFile(join(root, 'roundtrip.bin'))), digest(binary))
  remote.set('/switch', randomBytes(256 * 1024))
  const switched = await call('start_file_transfer', { ...args, remotePath: '/switch' })
  await until(async () => (await getStatus(switched.id)).bytes > 0)
  currentA = other
  await assert.rejects(() => getStatus(switched.id), { code: 'SFTP_TRANSFER_NOT_FOUND' })
  await until(async () => (await readdir(root)).every((name) => !name.endsWith('.part')))
  currentA = folder
  const stopped = await getStatus(switched.id)
  assert.equal(stopped.state, 'failed')
  assert.equal(stopped.code, 'HOST_PROJECT_CHANGED')
  assert.equal(digest(await readFile(join(root, 'roundtrip.bin'))), digest(binary))
  const next = await call('start_file_transfer', args)
  await until(async () => (await getStatus(next.id)).bytes > 0)
  store.revoke(root, hostId)
  sessions.revalidate()
  await until(async () => (await getStatus(next.id)).state === 'failed')
  assert.equal(digest(await readFile(join(root, 'roundtrip.bin'))), digest(binary))
  assert.equal((await readdir(root)).some((name) => name.endsWith('.part')), false)
})

async function until(check) {
  const end = Date.now() + 4000
  while (Date.now() < end) {
    if (await check()) return
    await delay(20)
  }
  assert.fail('The expected transfer state did not arrive')
}
