import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import test from 'node:test'
import { createBrokerOperations } from '../plugins/codex-ssh-tunnel/core/broker-operations.mjs'
import { HostStore } from '../plugins/codex-ssh-tunnel/core/host-store.mjs'
import { openAuthorizedConnection } from '../plugins/codex-ssh-tunnel/core/ssh-connection.mjs'
import { SessionRegistry } from '../plugins/codex-ssh-tunnel/core/session-registry.mjs'
import { newFixtureKey, startLoopbackSsh } from './fixtures/loopback-ssh.mjs'
import { createSftpFixture } from './fixtures/sftp-fixture.mjs'

const threadA = '00000000-0000-4000-8000-000000000011'
const threadB = '00000000-0000-4000-8000-000000000012'

test('sftp session capability controls reuse, mismatch errors, reconnect preservation, and SFTP_DISABLED', {
  timeout: 20000,
}, async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'codex-ssh-v2-sftp-cap-'))
  const projA = join(scratch, 'A')
  const projB = join(scratch, 'B')
  const keyFile = join(scratch, 'key.pem')
  const privateKey = newFixtureKey()
  await Promise.all([mkdir(projA), mkdir(projB), writeFile(keyFile, privateKey)])
  const rootA = await realpath(projA)
  const rootB = await realpath(projB)
  const remote = createSftpFixture()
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
    name: 'Cap Host', host: fixture.host, port: fixture.port, username: fixture.username, identityFile: keyFile,
  })
  store.grant(rootA, hostId)
  await assert.rejects(() => openAuthorizedConnection({ store, lease: store.connection(rootA, hostId) }), {
    code: 'HOST_KEY_UNCONFIRMED',
  })
  const fp = store.pendingFingerprints()[0]
  store.confirmFingerprint(fp.id, fp.fingerprint)

  let dialogCalls = []
  let activeDirA = projA
  const dispatch = createBrokerOperations({
    store,
    sessions,
    lookup: (id) => id === threadA ? activeDirA : rootB,
    nativeDialog: async (req) => {
      dialogCalls.push(req)
      if (req.action === 'save_grants') {
        return {
          status: 'COMMITTED',
          result: store.applyProjectGrants(req.projectRoot, {
            grantHostIds: req.grantHostIds,
            revokeHostIds: req.revokeHostIds,
            expectedGrantToken: req.expectedGrantToken,
          }),
        }
      }
      return { status: 'CANCELLED' }
    },
  })
  const call = (method, args = {}, tid = threadA) => dispatch({ method, threadId: tid, args }, new AbortController().signal)

  // 1. Terminal-only session (sftp: false) + concurrent reuse coalesce
  const [term1, term2] = await Promise.all([
    call('create_session', { hostId, sftp: false }),
    call('create_session', { hostId, sftp: false }),
  ])
  assert.equal(term1.id, term2.id)
  assert.equal(term1.sftp, false)

  // Shell & exec keep working normally on sftp: false session
  const execRes = await call('exec', { sessionId: term1.id, command: 'fixture-marker' })
  assert.equal(execRes.success, true)

  // All SFTP/transfer tools fail immediately with SFTP_DISABLED
  await assert.rejects(() => call('sftp_list', { sessionId: term1.id, remotePath: '.' }), { code: 'SFTP_DISABLED' })
  await assert.rejects(() => call('sftp_mkdir', { sessionId: term1.id, remotePath: '/x' }), { code: 'SFTP_DISABLED' })
  await assert.rejects(() => call('start_file_transfer', {
    sessionId: term1.id, direction: 'upload', localPath: 'a.txt', remotePath: '/a.txt',
  }), { code: 'SFTP_DISABLED' })

  // 2. existing mode with opposite capability returns SSH_SESSION_CAPABILITY_MISMATCH
  await assert.rejects(() => call('create_session', { hostId, mode: 'existing', sftp: true }), {
    code: 'SSH_SESSION_CAPABILITY_MISMATCH',
  })

  // 3. Reconnect preserves sftp: false
  fixture.disconnect()
  const deadline = Date.now() + 4000
  while (Date.now() < deadline) {
    const s = (await call('list_sessions')).sessions.find((item) => item.id === term1.id)
    if (s?.generation === 2) {
      assert.equal(s.sftp, false)
      break
    }
    await delay(20)
  }

  // 4. Default reuse (sftp: true) opens a separate SFTP session instead of reusing term1
  const sftpSession = await call('create_session', { hostId })
  assert.notEqual(sftpSession.id, term1.id)
  assert.equal(sftpSession.sftp, true)
  assert.equal((await call('sftp_list', { sessionId: sftpSession.id, remotePath: '.' })).path, '/')
  assert.equal((await call('list_sessions')).sessions.length, 2)

  // 5. workbench_snapshot strictly isolates project B and omits secrets/other paths
  const snapA = await call('workbench_snapshot', {}, threadA)
  assert.equal(snapA.projectRoot, rootA)
  assert.equal(snapA.hosts[0].grantedToCurrent, true)
  assert.equal(snapA.sessions.length, 2)
  assert.equal('secret' in snapA.hosts[0] || 'grants' in snapA.hosts[0], false)

  const snapB = await call('workbench_snapshot', {}, threadB)
  assert.equal(snapB.projectRoot, rootB)
  assert.equal(snapB.hosts[0].grantedToCurrent, false)
  assert.deepEqual(snapB.sessions, [])

  // 6. set_ui_preference validates and saves UI language without touching grants
  assert.deepEqual(await call('set_ui_preference', { language: 'zh-CN' }), { language: 'zh-CN' })
  assert.equal((await call('workbench_snapshot')).uiPreferences.language, 'zh-CN')

  // 7. Revoking host via workbench_action revalidates and closes A's active sessions immediately
  const revokeRes = await call('workbench_action', {
    action: 'save_grants',
    grantHostIds: [],
    revokeHostIds: [hostId],
    expectedGrantToken: snapA.grantToken,
  })
  assert.equal(revokeRes.status, 'COMMITTED')
  assert.equal(dialogCalls.at(-1).activeSessionCountToClose, 2)
  assert.deepEqual((await call('list_sessions')).sessions, [])

  // 8. Switch project mid-dialog fails cleanly with HOST_PROJECT_CHANGED
  const dirtyDispatch = createBrokerOperations({
    store,
    sessions,
    lookup: () => activeDirA,
    nativeDialog: async () => {
      activeDirA = rootB
      return { status: 'COMMITTED' }
    },
  })
  const snapA2 = store.listManagedSnapshot(rootA)
  await assert.rejects(() => dirtyDispatch({
    method: 'workbench_action',
    threadId: threadA,
    args: { action: 'save_grants', grantHostIds: [hostId], revokeHostIds: [], expectedGrantToken: snapA2.grantToken },
  }, new AbortController().signal), { code: 'HOST_PROJECT_CHANGED' })
})

test('server tools/list advertises exactly 17 model-visible tools and fullscreen-capable resource meta', async () => {
  const target = decodeURIComponent(new URL('../plugins/codex-ssh-tunnel/probe/server.mjs', import.meta.url).pathname)
    .replace(/^\/([A-Za-z]:)/, '$1')
  const env = { ...process.env }
  delete env.CODEX_SSH_TUNNEL_ENABLE_PROBE
  const raw = await new Promise((resolve, reject) => {
    const child = execFile(process.execPath, [target], { env, windowsHide: true }, (err, stdout) => {
      if (err) reject(err)
      else resolve(stdout)
    })
    child.stdin.end([
      { jsonrpc: '2.0', id: 1, method: 'tools/list' },
      { jsonrpc: '2.0', id: 2, method: 'resources/list' },
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'workbench_snapshot', arguments: {} } },
    ].map((x) => JSON.stringify(x)).join('\n') + '\n')
  })
  const responses = raw.trim().split('\n').map((line) => JSON.parse(line))
  const tools = responses.find((r) => r.id === 1).result.tools
  const resources = responses.find((r) => r.id === 2).result.resources
  const modelVisible = tools.filter((t) => !t._meta?.ui?.visibility || t._meta.ui.visibility.includes('model'))
  assert.equal(modelVisible.length, 17)
  assert.equal(tools.some((t) => t.name === 'workbench_snapshot' && t._meta?.ui?.visibility?.[0] === 'app'), true)
  assert.equal(tools.some((t) => t.name === 'workbench_action' && t._meta?.ui?.visibility?.[0] === 'app'), true)
  const createTool = tools.find((t) => t.name === 'create_session')
  assert.equal(createTool.inputSchema.properties.sftp.type, 'boolean')
  assert.deepEqual(resources[0]._meta['openai/ui'].availableDisplayModes, ['inline', 'fullscreen'])
  assert.equal(resources[0]._meta['openai/ui'].preferredDisplayMode, 'fullscreen')
  const openTool = tools.find((t) => t.name === 'open_ssh_workbench')
  assert.equal('availableDisplayModes' in openTool._meta['openai/ui'], false)
  // Silent app-only tool error returns empty content array
  const missingThread = responses.find((r) => r.id === 3).result
  assert.equal(missingThread.isError, true)
  assert.deepEqual(missingThread.content, [])
  assert.equal(missingThread.structuredContent.status, 'HOST_THREAD_MISSING')
})
