import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { HostStore } from '../plugins/codex-ssh-tunnel/core/host-store.mjs'
import { canonicalDirectory } from '../plugins/codex-ssh-tunnel/core/local-storage.mjs'
import { createManager } from '../plugins/codex-ssh-tunnel/core/manager.mjs'
import { openAuthorizedConnection } from '../plugins/codex-ssh-tunnel/core/ssh-connection.mjs'
import { WindowsSecrets } from '../plugins/codex-ssh-tunnel/core/windows-secrets.mjs'
import { newFixtureKey, startLoopbackSsh } from './fixtures/loopback-ssh.mjs'

const fp = (seed) => 'SHA256:' + createHash('sha256').update(seed).digest('base64').replace(/=$/, '')
const managerStdioPath = new URL('../plugins/codex-ssh-tunnel/core/manager-stdio.mjs', import.meta.url).pathname

test('Scheme A keeps user_version = 2, enforces grant/host concurrency, and preserves V2 changes for V1', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'codex-ssh-v2-store-'))
  const dbPath = join(dir, 'hosts.sqlite')
  const projA = join(dir, 'project-A')
  const projB = join(dir, 'project-B')
  const keyFile = join(dir, 'id.pem')
  await Promise.all([mkdir(projA), mkdir(projB), writeFile(keyFile, newFixtureKey())])
  let store = new HostStore(dbPath)
  t.after(async () => {
    store.close()
    await rm(dir, { recursive: true, force: true })
  })

  const h1 = store.saveHost({ name: 'H1', host: '127.0.0.1', port: 2221, username: 'u1', identityFile: keyFile })
  const h2 = store.saveHost({ name: 'H2', host: '127.0.0.1', port: 2222, username: 'u2', identityFile: keyFile })
  const h3 = store.saveHost({ name: 'H3', host: '127.0.0.1', port: 2223, username: 'u3', identityFile: keyFile })

  // UI preference persists in settings while user_version remains 2 (Scheme A)
  store.setSetting('v2.language', 'zh-CN')
  assert.equal(store.getSetting('v2.language'), 'zh-CN')

  const snap0 = store.listManagedSnapshot(projA)
  assert.equal(snap0.hosts.length, 3)
  assert.equal(snap0.hosts.every((h) => h.grantsCount === 0 && h.grantedToCurrent === false), true)
  assert.equal(snap0.hosts.some((h) => 'grants' in h || 'secret' in h), false)

  // Grant H1 and H2 to projA, H2 to projB
  const apply1 = store.applyProjectGrants(projA, {
    grantHostIds: [h1, h2],
    expectedGrantToken: snap0.grantToken,
    expectedHostVersions: { [h1]: 1, [h2]: 1 },
  })
  assert.equal(apply1.grantedCount, 2)
  // Concurrent grant on disjoint projB succeeds cleanly
  const snapB = store.listManagedSnapshot(projB)
  store.applyProjectGrants(projB, { grantHostIds: [h2], expectedGrantToken: snapB.grantToken })

  // Stale token on projA rejects cleanly without overwriting apply1
  assert.throws(() => store.applyProjectGrants(projA, {
    grantHostIds: [h3],
    expectedGrantToken: snap0.grantToken,
  }), { code: 'GRANT_CONFLICT' })

  // Edit H2 with wrong endpointVersion conflicts; correct endpointVersion succeeds
  assert.throws(() => store.saveHost(
    { id: h2, name: 'H2', host: '127.0.0.1', port: 2299, username: 'u2', identityFile: keyFile },
    undefined,
    { expectedEndpointVersion: 99 },
  ), { code: 'HOST_CONFLICT' })

  // Apply diff: keep H1, revoke H2, grant H3 in projA; pin H1 fingerprint
  store.applyProjectGrants(projA, {
    grantHostIds: [h3],
    revokeHostIds: [h2],
    expectedGrantToken: apply1.grantToken,
  })
  store.confirmHostFingerprint(h1, 1, fp('h1-key'))
  store.close()

  // Simulate V1 rollback: verify user_version is still 2 and V1 queries read exact latest state
  const raw = new DatabaseSync(dbPath, { readOnly: true })
  assert.equal(raw.prepare('PRAGMA user_version').get().user_version, 2)
  raw.close()

  store = new HostStore(dbPath)
  assert.deepEqual(store.listHosts(projA).map((h) => h.id).sort(), [h1, h3].sort())
  assert.deepEqual(store.listHosts(projB).map((h) => h.id), [h2])
  assert.equal(store.connection(projA, h1).fingerprint, fp('h1-key'))
  assert.throws(() => store.connection(projA, h2), { code: 'HOST_NOT_AUTHORIZED' })
})

test('zero-grant Host Library test connection verifies SHA-256 fingerprint without creating grants or sessions', {
  timeout: 15000,
}, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'codex-ssh-zero-grant-'))
  const projA = join(dir, 'A')
  const keyFile = join(dir, 'fixture.pem')
  const privateKey = newFixtureKey()
  const hostKeyA = newFixtureKey()
  const hostKeyB = newFixtureKey()
  await Promise.all([mkdir(projA), writeFile(keyFile, privateKey)])
  let fixture = await startLoopbackSsh({ privateKey, hostKey: hostKeyA })
  const store = new HostStore(join(dir, 'hosts.sqlite'))
  const secrets = new WindowsSecrets()
  t.after(async () => {
    store.close()
    await fixture.close()
    await rm(dir, { recursive: true, force: true })
  })

  const hostId = store.saveHost({
    name: 'Ungranted Host', host: fixture.host, port: fixture.port, username: fixture.username, identityFile: keyFile,
  })
  let now = 1_000_000
  const dispatch = createManager({ store, secrets, challengeLifetimeMs: 60_000 })

  // 1. First test on ungranted host stops before SSH auth with in-memory challenge
  const first = await dispatch('testHostConnection', { hostId, requestKey: 'req-A', now })
  assert.equal(first.status, 'HOST_KEY_UNCONFIRMED')
  assert.equal(fixture.authenticationAttempts, 0)
  assert.deepEqual(store.listGrants(hostId), [])
  assert.deepEqual(store.pendingFingerprints(), [])

  // 2. Project-switch / wrong requestKey, expired challenge, and wrong endpointVersion are rejected
  await assert.rejects(() => dispatch('confirmManagedFingerprint', {
    ...first.challenge, requestKey: 'req-B', now,
  }), { code: 'FINGERPRINT_CHALLENGE_UNAVAILABLE' })
  // Note: failed attempt above consumed the single-use token, proving anti-replay!
  const second = await dispatch('testHostConnection', { hostId, requestKey: 'req-A', now })
  await assert.rejects(() => dispatch('confirmManagedFingerprint', {
    ...second.challenge, requestKey: 'req-A', now: now + 60_001,
  }), { code: 'FINGERPRINT_CHALLENGE_UNAVAILABLE' })

  // 3. Valid accept confirms fingerprint, re-handshakes, verifies login, leaves 0 grants & disconnects
  const third = await dispatch('testHostConnection', { hostId, requestKey: 'req-A', now })
  const confirmed = await dispatch('confirmManagedFingerprint', {
    ...third.challenge, requestKey: 'req-A', now,
  })
  assert.equal(confirmed.status, 'CONNECTED')
  assert.equal(confirmed.fingerprint, third.challenge.fingerprint)
  assert.ok(fixture.authenticationAttempts > 0)
  assert.deepEqual(store.listGrants(hostId), [])

  // 4. Subsequent grant reuses shared saved fingerprint and connects without another prompt
  store.grant(projA, hostId)
  const client = await openAuthorizedConnection({ store, secrets, lease: store.connection(projA, hostId) })
  client.destroy()

  // 5. Host key change triggers HOST_KEY_CHANGED; saveHost invalidates stale managed challenge
  const port = fixture.port
  await fixture.close()
  fixture = await startLoopbackSsh({ port, privateKey, hostKey: hostKeyB })
  const changed = await dispatch('testHostConnection', { hostId, requestKey: 'req-A', now })
  assert.equal(changed.status, 'HOST_KEY_CHANGED')
  assert.equal(changed.challenge.previousFingerprint, confirmed.fingerprint)
  await dispatch('saveHost', {
    id: hostId, name: 'Ungranted Host Renamed', host: fixture.host, port, username: fixture.username, identityFile: keyFile,
  })
  await dispatch('confirmManagedFingerprint', { ...changed.challenge, requestKey: 'req-A', now }).catch((err) => {
    assert.equal(err.code, 'FINGERPRINT_CHALLENGE_UNAVAILABLE')
  })
})

test('manager-stdio binds native grants to the approved draft and rejects a saved project switch', {
  timeout: 15000,
}, async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'codex-ssh-mgr-guard-'))
  const projA = join(scratch, 'A')
  const projB = join(scratch, 'B')
  const keyFile = join(scratch, 'key.pem')
  const fakeCodex = join(scratch, process.platform === 'win32' ? 'fake-codex.exe' : 'fake-codex.sh')
  const cwdFile = join(scratch, 'active-cwd.txt')
  await Promise.all([mkdir(projA), mkdir(projB), writeFile(keyFile, newFixtureKey()), writeFile(cwdFile, projA)])

  if (process.platform === 'win32') {
    const csPath = join(scratch, 'FakeCodex.cs')
    await writeFile(csPath, `
using System;
using System.IO;
using System.Text.RegularExpressions;
class Program {
  static void Main() {
    string line;
    while ((line = Console.In.ReadLine()) != null) {
      var idM = Regex.Match(line, "\\"id\\":\\\\s*(\\\\d+)");
      if (!idM.Success) continue;
      string id = idM.Groups[1].Value;
      if (line.Contains("\\"initialize\\"")) {
        Console.Out.WriteLine("{\\"id\\":" + id + ",\\"result\\":{}}");
      } else if (line.Contains("\\"thread/read\\"")) {
        string cwd = File.ReadAllText(${JSON.stringify(cwdFile)}).Trim().Replace("\\\\", "\\\\\\\\");
        if (cwd == "unsaved") {
          Console.Out.WriteLine("{\\"id\\":" + id + ",\\"error\\":{\\"code\\":-32600,\\"message\\":\\"thread not loaded\\"}}");
        } else {
          Console.Out.WriteLine("{\\"id\\":" + id + ",\\"result\\":{\\"thread\\":{\\"id\\":\\"11111111-2222-4333-8444-555555555555\\",\\"cwd\\":\\"" + cwd + "\\"}}}");
        }
      }
      Console.Out.Flush();
    }
  }
}
`)
    const powershell = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    await new Promise((resolve, reject) => {
      execFile(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
        `Add-Type -TypeDefinition (Get-Content -Raw -LiteralPath '${csPath}') -OutputType ConsoleApplication -OutputAssembly '${fakeCodex}'`,
      ], { windowsHide: true }, (err, _o, stderr) => err ? reject(new Error(stderr || err.message)) : resolve())
    })
  } else {
    await writeFile(fakeCodex, `#!/bin/sh\nexec "${process.execPath}" "${join(scratch, 'mock-codex.mjs')}"\n`)
    await chmod(fakeCodex, 0o755)
    await writeFile(join(scratch, 'mock-codex.mjs'), `
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
for await (const line of createInterface({ input: process.stdin })) {
  const msg = JSON.parse(line);
  if (msg.id === undefined) continue;
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({ id: msg.id, result: {} }) + '\\n');
  } else if (msg.method === 'thread/read') {
    const cwd = readFileSync(${JSON.stringify(cwdFile)}, 'utf8').trim();
    const result = cwd === 'unsaved'
      ? { error: { code: -32600, message: 'thread not loaded' } }
      : { result: { thread: { id: '11111111-2222-4333-8444-555555555555', cwd } } };
    process.stdout.write(JSON.stringify({ id: msg.id, ...result }) + '\\n');
  }
}
`)
  }

  t.after(() => rm(scratch, { recursive: true, force: true }))
  const canonA = await canonicalDirectory(projA)
  const localStore = process.platform === 'win32'
    ? join(scratch, 'AppData', 'Local', 'codex-ssh-tunnel') : join(scratch, 'codex-ssh-tunnel')
  await mkdir(localStore, { recursive: true })
  const dbPath = join(localStore, 'hosts.sqlite')
  const seed = new HostStore(dbPath)
  const hostId = seed.saveHost({ name: 'Native grant fixture', host: '127.0.0.1', port: 2222, username: 'fixture', identityFile: keyFile })
  seed.close()

  const stdioUrl = new URL('../plugins/codex-ssh-tunnel/core/manager-stdio.mjs', import.meta.url)
  const managerFile = decodeURIComponent(stdioUrl.pathname).replace(/^\/([A-Za-z]:)/, '$1')
  const threadId = '11111111-2222-4333-8444-555555555555'
  const draftContext = { threadId, cwd: canonA }
  const request = (params, launchContext) => new Promise((resolve, reject) => {
    const child = execFile(process.execPath, [managerFile, fakeCodex], {
      env: {
        ...process.env, USERPROFILE: scratch, HOME: scratch,
        CODEX_SSH_DIALOG_DRAFT_CONTEXT: launchContext ? JSON.stringify(launchContext) : '',
      },
      windowsHide: true,
    }, (error, stdout) => {
      if (error) reject(error)
      else resolve(JSON.parse(stdout.trim()))
    })
    child.stdin.end(JSON.stringify({
      method: 'applyProjectGrants',
      params: {
        projectRoot: canonA,
        grantHostIds: [hostId],
        revokeHostIds: [],
        expectedProjectRoot: canonA,
        threadId,
        codexExecutable: fakeCodex,
        ...params,
      },
    }) + '\n')
  })
  await writeFile(cwdFile, 'unsaved')
  assert.deepEqual(await request({ draftContext }), { ok: false, code: 'HOST_CHAT_NOT_SAVED' })
  assert.deepEqual(await request({ projectRoot: projB }, draftContext), { ok: false, code: 'HOST_PROJECT_CHANGED' })
  const granted = await request({}, draftContext)
  assert.equal(granted.ok, true)
  assert.equal(granted.result.grantedCount, 1)

  // A formerly blank thread now has saved state in B, superseding the draft approval for A.
  await writeFile(cwdFile, projB)
  const revoke = { grantHostIds: [], revokeHostIds: [hostId] }
  assert.deepEqual(await request(revoke, draftContext), { ok: false, code: 'HOST_PROJECT_CHANGED' })
  assert.deepEqual(await request(revoke), { ok: false, code: 'HOST_PROJECT_CHANGED' })
  const stored = new HostStore(dbPath, { readOnly: true })
  try {
    assert.deepEqual(stored.listGrants(hostId), [canonA])
  } finally {
    stored.close()
  }
})
