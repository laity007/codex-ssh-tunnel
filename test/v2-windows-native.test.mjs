import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { HostStore } from '../plugins/codex-ssh-tunnel/core/host-store.mjs'
import { newFixtureKey, startLoopbackSsh } from './fixtures/loopback-ssh.mjs'

const run = promisify(execFile)
const pluginRoot = new URL('../plugins/codex-ssh-tunnel/', import.meta.url)

test('Windows native dialog handles DPAPI edit_host, zero-grant test_host, save_grants, and delete_host', {
  skip: process.platform !== 'win32', timeout: 50000,
}, async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'codex-ssh-v2-dialog-'))
  const projA = join(scratch, 'ProjectA')
  const fixture = await startLoopbackSsh()
  t.after(async () => {
    await fixture.close()
    await rm(scratch, { recursive: true, force: true })
  })
  await mkdir(projA)

  const nativeSource = await readFile(new URL('manager/native-dialog.ps1', pluginRoot), 'utf8')
  const managerStdioPath = decodeURIComponent(new URL('core/manager-stdio.mjs', pluginRoot).pathname)
    .replace(/^\/([A-Za-z]:)/, '$1')
  const harnessPath = join(scratch, 'dialog-smoke.ps1')
  const powershell = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')

  const invokeDialog = async (payload, exerciseSteps) => {
    const modded = nativeSource.replace('$null = $window.ShowDialog()', `
      $window.WindowState = 'Minimized'
      $window.ShowInTaskbar = $false
      $null = $window.Dispatcher.BeginInvoke([Action]{
        try {
          ${exerciseSteps}
        } catch {
          Write-Error $_
          try { $window.Close() } catch {}
        }
      }, [Windows.Threading.DispatcherPriority]::ApplicationIdle)
      $null = $window.ShowDialog()
    `)
    await writeFile(harnessPath, modded, 'utf8')
    return await new Promise((resolve, reject) => {
      const child = execFile(powershell, ['-NoLogo', '-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-File', harnessPath], {
        env: { ...process.env, USERPROFILE: scratch },
        timeout: 18000,
        windowsHide: true,
      }, (err, stdout, stderr) => {
        if (err) reject(new Error(`${err.message}\nSTDERR: ${stderr}\nSTDOUT: ${stdout}`))
        else resolve(JSON.parse(stdout.trim().split(/\r?\n/).at(-1)))
      })
      child.stdin.end(JSON.stringify({
        ...payload,
        nodeExecutable: process.execPath,
        managerStdioPath,
      }) + '\n')
    })
  }

  // 1. edit_host creates host with password (DPAPI) and WITHOUT granting
  const editRes = await invokeDialog({
    action: 'edit_host',
    mode: 'create',
    projectRoot: projA,
    projectName: 'ProjectA',
    host: { name: 'V2 Zero', host: fixture.host, port: fixture.port, username: fixture.username, authMethod: 'password' },
    language: 'en',
  }, `
    $ui.Secret.Password = '${fixture.password}'
    $ui.Confirm.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Primitives.ButtonBase]::ClickEvent))
  `)
  assert.equal(editRes.status, 'COMMITTED')
  assert.ok(editRes.hostId)

  const dbPath = join(scratch, 'AppData', 'Local', 'codex-ssh-tunnel', 'hosts.sqlite')
  let store = new HostStore(dbPath, { readOnly: true })
  assert.deepEqual(store.listGrants(editRes.hostId), [])
  store.close()

  // 2. test_host on the UNGRANTED host reviews SHA-256 fingerprint, trusts & tests login -> 0 grants left!
  const testRes = await invokeDialog({
    action: 'test_host',
    projectRoot: projA,
    projectName: 'ProjectA',
    host: {
      id: editRes.hostId, name: 'V2 Zero', host: fixture.host, port: fixture.port,
      username: fixture.username, authMethod: 'password', hasSecret: true, grantsCount: 0,
    },
    language: 'zh-CN',
  }, `
    if (-not $script:pendingChallenge) { throw 'Expected pending SHA-256 challenge in test_host' }
    $ui.TrustAndTest.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Primitives.ButtonBase]::ClickEvent))
    $window.Close()
  `)
  assert.equal(testRes.status, 'CONNECTED')
  assert.equal(testRes.trusted, true)
  assert.ok(fixture.authenticationAttempts > 0)

  store = new HostStore(dbPath, { readOnly: true })
  assert.deepEqual(store.listGrants(editRes.hostId), [])
  assert.equal(store.listManagedSnapshot(projA).hosts[0].trusted, true)
  const snap = store.listManagedSnapshot(projA)
  store.close()

  // 3. save_grants confirms grant for ProjectA, then delete_host removes it
  const grantRes = await invokeDialog({
    action: 'save_grants',
    projectRoot: projA,
    projectName: 'ProjectA',
    grantHostIds: [editRes.hostId],
    revokeHostIds: [],
    grantHosts: [snap.hosts[0]],
    revokeHosts: [],
    expectedGrantToken: snap.grantToken,
    expectedHostVersions: { [editRes.hostId]: snap.hosts[0].endpointVersion },
    activeSessionCountToClose: 0,
    language: 'en',
  }, `
    $ui.Confirm.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Primitives.ButtonBase]::ClickEvent))
  `)
  assert.equal(grantRes.status, 'COMMITTED')
  assert.equal(grantRes.result.grantedCount, 1)

  const delRes = await invokeDialog({
    action: 'delete_host',
    projectRoot: projA,
    projectName: 'ProjectA',
    host: { ...snap.hosts[0], grantsCount: 1 },
    activeSessionsCount: 0,
    language: 'en',
  }, `
    $ui.Confirm.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Primitives.ButtonBase]::ClickEvent))
  `)
  assert.equal(delRes.status, 'COMMITTED')
  assert.equal(delRes.deleted, true)

  // 4. import_openssh previews & saves checked entry into store
  const sshCfg = join(scratch, 'ssh_config')
  const importKey = join(scratch, 'imported.pem')
  await writeFile(importKey, newFixtureKey())
  await writeFile(sshCfg, `Host imported-box\n  HostName ${fixture.host}\n  Port ${fixture.port}\n  User ${fixture.username}\n  IdentityFile "${importKey}"\n`)
  const importRes = await invokeDialog({
    action: 'import_openssh',
    projectRoot: projA,
    projectName: 'ProjectA',
    openSshPath: sshCfg,
    entries: [{ name: 'imported-box', host: fixture.host, port: fixture.port, username: fixture.username, identityFile: importKey, warnings: [] }],
    language: 'en',
  }, `
    $ui.Confirm.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Primitives.ButtonBase]::ClickEvent))
  `)
  assert.equal(importRes.status, 'COMMITTED')
  assert.equal(importRes.importedIds.length, 1)

  // 5. review_fingerprint confirms pending session challenge via WPF dialog
  store = new HostStore(dbPath)
  const importedId = importRes.importedIds[0]
  store.grant(projA, importedId)
  const obs = store.observeFingerprint(store.connection(projA, importedId), 'SHA256:BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB')
  const challenge = store.pendingFingerprints()[0]
  store.close()
  assert.equal(obs.status, 'HOST_KEY_UNCONFIRMED')

  const reviewRes = await invokeDialog({
    action: 'review_fingerprint',
    projectRoot: projA,
    projectName: 'ProjectA',
    challenge,
    language: 'zh-CN',
  }, `
    $ui.Confirm.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Primitives.ButtonBase]::ClickEvent))
  `)
  assert.equal(reviewRes.status, 'TRUSTED')
  store = new HostStore(dbPath, { readOnly: true })
  assert.equal(store.listManagedSnapshot(projA).hosts.find((h) => h.id === importedId).trusted, true)
  store.close()
})

test('Windows launchers find Node.js and Codex without PATH entries and install cleanly', {
  skip: process.platform !== 'win32', timeout: 30000,
}, async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'codex-ssh-v2-pathless-'))
  t.after(() => rm(scratch, { recursive: true, force: true }))
  const codexHome = join(scratch, 'codex-home')
  await mkdir(codexHome)
  const stageScript = decodeURIComponent(new URL('../scripts/stage-plugin.mjs', import.meta.url).pathname)
    .replace(/^\/([A-Za-z]:)/, '$1')
  const { stdout: stagedOut } = await run(process.execPath, [stageScript, scratch], { windowsHide: true })
  const marketplaceDir = stagedOut.trim()

  const powershell = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const strippedPath = `${process.env.SystemRoot}\\System32;${process.env.SystemRoot};${process.env.SystemRoot}\\System32\\WindowsPowerShell\\v1.0`
  const env = {
    ...process.env,
    PATH: strippedPath,
    Path: strippedPath,
    CODEX_HOME: codexHome,
    USERPROFILE: scratch,
  }
  const helper = join(marketplaceDir, 'plugins', 'codex-ssh-tunnel', 'manager', 'Resolve-Runtime.ps1')
  const probeOut = await run(powershell, [
    '-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
    `. '${helper}'; $n = Resolve-NodeExecutable; $c = Resolve-CodexExecutable; Write-Output "$n|$c"`,
  ], { env, windowsHide: true })
  const [foundNode, foundCodex] = probeOut.stdout.trim().split('|')
  assert.match(foundNode, /node\.exe$/i)
  assert.match(foundCodex, /codex\.exe$/i)

  const installRes = await run(powershell, [
    '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', join(marketplaceDir, 'Install-Windows.ps1'),
  ], { env, windowsHide: true })
  assert.match(installRes.stdout, /SSH Workbench/)

  const uninstallRes = await run(powershell, [
    '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-Command', `& '${join(marketplaceDir, 'Uninstall-Windows.ps1')}' -Confirm:$false`,
  ], { env, windowsHide: true })
  assert.match(uninstallRes.stdout, /preserved/)
})
