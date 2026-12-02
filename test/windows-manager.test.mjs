import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { newFixtureKey, startLoopbackSsh } from './fixtures/loopback-ssh.mjs'

const packageRoot = new URL('../plugins/codex-ssh-tunnel/', import.meta.url)
const run = promisify(execFile)

test('native Windows manager events save, grant, test, decline and revoke a fixture host', {
  skip: process.platform !== 'win32', timeout: 50000,
}, async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'codex-ssh-wpf-'))
  const privateKey = newFixtureKey()
  const fixture = await startLoopbackSsh({ privateKey })
  t.after(async () => {
    await fixture.close()
    await rm(scratch, { recursive: true, force: true })
  })
  const keyPath = join(scratch, 'fixture.pem')
  const configPath = join(scratch, 'config')
  const scriptPath = join(scratch, 'manager-smoke.ps1')
  const source = await readFile(new URL('manager/manager.ps1', packageRoot), 'utf8')
  const xaml = await readFile(new URL('manager/manager.xaml', packageRoot))
  const locale = await readFile(new URL('manager/zh-CN.json', packageRoot))
  const exercise = `
    function Click-Control($control) {
        $control.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Primitives.ButtonBase]::ClickEvent))
    }
    function Check-Status([string]$expected) {
        if ($ui.Status.Text -ne (Translate-Ui $expected)) {
            throw "Expected '$expected', got '$($ui.Status.Text)'"
        }
        [Console]::WriteLine("Manager action verified at $($smokeClock.ElapsedMilliseconds) ms: $expected")
    }
    [Console]::WriteLine("Manager initialized at $($smokeClock.ElapsedMilliseconds) ms")
    if ($ui.SaveHost.Content -eq 'Save host') { throw 'Chinese manager labels are missing' }
    $preview = Send-ManagementRequest 'inspectOpenSsh' @{ path = $env:CODEX_SSH_WPF_CONFIG }
    $ui.OpenSshEntries.ItemsSource = @($preview.entries)
    $ui.OpenSshEntries.SelectedIndex = 0
    Click-Control $ui.ApplyOpenSsh
    Check-Status 'Settings copied. Review the endpoint and save the host.'
    if ($ui.HostList.Items.Count -ne 0) { throw 'Preview saved a host before confirmation' }
    Click-Control $ui.SaveHost
    Check-Status 'Host saved.'
    if ($ui.HostList.Items.Count -ne 1) { throw 'Host list is out of sync' }
    $ui.ProjectRoot.Text = $env:USERPROFILE
    Click-Control $ui.GrantHost
    Check-Status 'Project access granted.'
    if ($ui.GrantList.Items.Count -ne 1) { throw 'Grant list is out of sync' }
    Click-Control $ui.CheckHost
    Check-Status 'Review the new host fingerprint below, then test again.'
    $ui.PendingList.SelectedIndex = 0
    Click-Control $ui.DeclineFingerprint
    Check-Status 'Host key declined.'
    if ($ui.PendingList.Items.Count -ne 0) { throw 'Declined fingerprint remains visible' }
    $ui.GrantList.SelectedIndex = 0
    Click-Control $ui.RevokeHost
    Check-Status 'Project access revoked.'
    if ($ui.GrantList.Items.Count -ne 0) { throw 'Revoked grant remains visible' }
    [Console]::WriteLine('WINDOWS_MANAGER_SMOKE_PASSED')
`
  assert.ok(source.includes('$null = $window.ShowDialog()'))
  const smokeSource = source.replace("$ErrorActionPreference = 'Stop'", `$&
$smokeClock = [Diagnostics.Stopwatch]::StartNew()
[Console]::WriteLine('Starting native Windows manager smoke test')`)
    .replace(/^\$backend = .*$/m, '$backend = $env:CODEX_SSH_WPF_BACKEND')
    .replace('$null = $window.ShowDialog()', exercise)
  await Promise.all([
    writeFile(scriptPath, smokeSource), writeFile(join(scratch, 'manager.xaml'), xaml),
    writeFile(join(scratch, 'zh-CN.json'), locale), writeFile(keyPath, privateKey),
    writeFile(configPath, `Host test-fixture\nHostName 127.0.0.1\nPort ${fixture.port}\nUser fixture\nIdentityFile "${keyPath}"\n`),
  ])
  const powershell = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const { stdout } = await run(powershell, [
    '-NoProfile', '-NonInteractive', '-STA', '-File', scriptPath, '-NodeExecutable', process.execPath, '-Language', 'zh',
  ], {
    env: {
      ...process.env,
      USERPROFILE: scratch,
      CODEX_SSH_WPF_BACKEND: fileURLToPath(new URL('core/manager-stdio.mjs', packageRoot)),
      CODEX_SSH_WPF_CONFIG: configPath,
    },
    timeout: 40000,
    windowsHide: true,
  })
  assert.match(stdout, /WINDOWS_MANAGER_SMOKE_PASSED/)
  t.diagnostic(stdout.trim())
  assert.equal(fixture.authenticationAttempts, 0)
})
