import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { HostStore } from '../plugins/codex-ssh-tunnel/core/host-store.mjs'
import { listProjectHosts } from '../plugins/codex-ssh-tunnel/core/host-tools.mjs'
import { canonicalDirectory } from '../plugins/codex-ssh-tunnel/core/local-storage.mjs'
import { WindowsSecrets } from '../plugins/codex-ssh-tunnel/core/windows-secrets.mjs'
import { startLoopbackSsh } from './fixtures/loopback-ssh.mjs'

const managerPath = fileURLToPath(new URL('../plugins/codex-ssh-tunnel/core/manager-stdio.mjs', import.meta.url))
const threadId = '11111111-2222-4333-8444-555555555555'

test('private manager stdio authorizes only the selected project and never returns a secret', {
  skip: process.platform !== 'win32', timeout: 15000,
}, async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'codex-ssh-manager-'))
  const projectA = join(root, 'A')
  const projectB = join(root, 'B')
  const dbPath = join(root, 'AppData', 'Local', 'codex-ssh-tunnel', 'hosts.sqlite')
  const fixture = await startLoopbackSsh()
  t.after(async () => {
    await fixture.close()
    await rm(root, { recursive: true, force: true })
  })
  await Promise.all([mkdir(projectA), mkdir(projectB)])
  const invoke = (method, params = {}) => new Promise((resolve, reject) => {
    const child = execFile(process.execPath, [managerPath, process.execPath], {
      env: { ...process.env, USERPROFILE: root },
      timeout: 8000,
      windowsHide: true,
    }, (error, stdout) => {
      try {
        if (error) throw new Error('The private management process failed')
        assert.equal(stdout.includes(fixture.password), false)
        resolve(JSON.parse(stdout))
      } catch (error) {
        reject(error)
      }
    })
    child.stdin.end(JSON.stringify({ method, params }) + '\n')
  })
  const saved = await invoke('saveHost', {
    name: 'Loopback fixture', host: fixture.host, port: fixture.port, username: fixture.username,
    authMethod: 'password', secret: fixture.password,
  })
  assert.equal(saved.ok, true)
  const hostId = saved.result.id
  const grant = await invoke('grantHost', { hostId, projectRoot: projectA })
  assert.equal(grant.ok, true)
  assert.equal(grant.result.projectRoot, await canonicalDirectory(projectA))
  assert.deepEqual(await invoke('checkHost', { hostId, projectRoot: projectA }), {
    ok: false, code: 'HOST_KEY_UNCONFIRMED',
  })
  assert.equal(fixture.authenticationAttempts, 0)
  const snapshot = await invoke('snapshot')
  assert.equal(snapshot.result.hosts[0].hasSecret, true)
  const pending = snapshot.result.pendingFingerprints[0]
  assert.equal((await invoke('confirmFingerprint', { id: pending.id, fingerprint: pending.fingerprint })).ok, true)
  assert.equal((await invoke('checkHost', { hostId, projectRoot: projectA })).result.status, 'CONNECTED')
  assert.ok(fixture.authenticationAttempts > 0)
  const fromProject = (project) => listProjectHosts({ threadId, cwd: projectA }, {
    path: dbPath,
    lookup: async (id, executable) => {
      assert.equal(id, threadId)
      assert.equal(executable, process.execPath)
      return project
    },
  })
  const a = await fromProject(projectA)
  assert.equal(a.hosts[0].id, hostId)
  assert.equal(a.hosts[0].trusted, true)
  assert.equal(a.hosts[0].hasSecret, undefined)
  assert.equal(a.hosts[0].identityFile, undefined)
  assert.deepEqual(await fromProject(projectB), { status: 'OK', hosts: [], projectName: 'B' })
  const store = new HostStore(dbPath, { readOnly: true })
  try {
    const credentials = store.connection(grant.result.projectRoot, hostId)
    assert.equal(await new WindowsSecrets().open(credentials.secret), fixture.password)
  } finally {
    store.close()
  }
  assert.equal((await invoke('revokeHost', { hostId, projectRoot: grant.result.projectRoot })).result.revoked, true)
  assert.deepEqual(await fromProject(projectA), { status: 'OK', hosts: [], projectName: 'A' })
})
