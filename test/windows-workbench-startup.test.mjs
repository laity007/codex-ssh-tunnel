import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import { createInterface } from 'node:readline'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { HostStore } from '../plugins/codex-ssh-tunnel/core/host-store.mjs'

const run = promisify(execFile)
const repo = fileURLToPath(new URL('../', import.meta.url))
const server = 'codex_ssh_tunnel'
const uri = 'ui://codex-ssh-tunnel/workbench'

test('installed Windows workbench starts twice without Node on PATH and lazily starts the broker', {
  skip: process.platform !== 'win32', timeout: 45000,
}, async (t) => {
  const scratch = await realpath(await mkdtemp(join(tmpdir(), 'codex-ssh-workbench-cold-')))
  let stopBroker
  t.after(async () => {
    try {
      await stopBroker?.()
    } finally {
      await rm(scratch, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 })
    }
  })
  const codexHome = join(scratch, 'codex-home')
  const project = join(scratch, '中文项目 Sample Project')
  const library = join(scratch, 'AppData', 'Local', 'codex-ssh-tunnel')
  await Promise.all([mkdir(codexHome), mkdir(project), mkdir(library, { recursive: true })])
  const database = join(library, 'hosts.sqlite')
  const hostName = '回环测试主机'
  const initialStore = new HostStore(database)
  const hostId = initialStore.saveHost({
    name: hostName, host: 'ssh-fixture.invalid', username: 'fixture', identityFile: join(scratch, 'fixture-key'),
  })
  initialStore.grant(project, hostId)
  initialStore.close()

  const system32 = join(process.env.SystemRoot, 'System32')
  const powershell = join(system32, 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toLowerCase() !== 'path'))
  Object.assign(env, {
    Path: `${system32};${process.env.SystemRoot}`,
    NVM_SYMLINK: dirname(process.execPath),
    CODEX_HOME: codexHome,
    CODEX_SSH_TUNNEL_ENABLE_PROBE: '0',
    USERPROFILE: scratch,
  })
  const processOptions = { env, windowsHide: true, timeout: 10000 }
  await assert.rejects(run(join(system32, 'where.exe'), ['node.exe'], processOptions), { code: 1 })

  const { stdout: staged } = await run(process.execPath, [join(repo, 'scripts', 'stage-plugin.mjs'), scratch],
    processOptions)
  const marketplace = staged.trim()
  const pluginRoot = join(marketplace, 'plugins', 'codex-ssh-tunnel')
  const helper = join(pluginRoot, 'manager', 'Resolve-Runtime.ps1')
  const { stdout: executable } = await run(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
    `. '${helper.replaceAll("'", "''")}'; Resolve-CodexExecutable`], processOptions)
  const codex = executable.trim()
  await run(codex, ['plugin', 'marketplace', 'add', marketplace], processOptions)
  await run(codex, ['plugin', 'add', 'codex-ssh-tunnel@codex-ssh-tunnel-local'], processOptions)
  await run(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', join(marketplace, 'Install-Windows.ps1'), '-CodexExecutable', codex], processOptions)

  const { version } = JSON.parse(await readFile(join(pluginRoot, '.codex-plugin', 'plugin.json'), 'utf8'))
  const cachedManifest = join(codexHome, 'plugins', 'cache', 'codex-ssh-tunnel-local', 'codex-ssh-tunnel', version, '.mcp.json')
  const installedServer = JSON.parse(await readFile(cachedManifest, 'utf8')).mcpServers[server]
  assert.ok(isAbsolute(installedServer.command), 'The installed workbench must start Node directly')
  assert.match(installedServer.command, /\\node\.exe$/i)
  assert.deepEqual(installedServer.args, ['./probe/server.mjs'])
  assert.equal(installedServer.env.CODEX_SSH_TUNNEL_RUNTIME_CODEX, codex)

  stopBroker = () => run(process.execPath, [join(pluginRoot, 'core', 'stop-broker.mjs')], processOptions)

  for (const language of ['zh-CN', 'en']) {
    const child = spawn(codex, ['app-server', '--enable', 'enable_mcp_apps'], { env, windowsHide: true })
    const exit = once(child, 'exit')
    const responses = createInterface({ input: child.stdout })
    const messages = responses[Symbol.asyncIterator]()
    let nextId = 0
    let stderr = ''
    child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-6000) })
    const send = (message) => child.stdin.write(JSON.stringify(message) + '\n')
    async function request(method, params) {
      const id = ++nextId
      send({ jsonrpc: '2.0', id, method, params })
      while (true) {
        const message = await messages.next()
        assert.ok(!message.done, `App Server closed during ${method}\n${stderr}`)
        const body = JSON.parse(message.value)
        if (body.id !== id) continue
        assert.ok(!body.error, `${method} failed: ${JSON.stringify(body.error)}\n${stderr}`)
        return body.result
      }
    }
    try {
      await request('initialize', {
        clientInfo: { name: 'ssh-workbench-startup-test', version: '1.0.0' },
        capabilities: { experimentalApi: true },
      })
      send({ method: 'initialized' })
      const { thread } = await request('thread/start', { cwd: project })
      const { data } = await request('mcpServerStatus/list', { threadId: thread.id, serverName: server })
      const tools = data.find(({ name }) => name === server)?.tools ?? {}
      const entry = Object.values(tools).find(({ name }) => name === 'open_ssh_workbench')
      assert.equal(entry?._meta.ui.resourceUri, uri, `Workbench missing from the installed MCP catalog\n${stderr}`)
      const resource = await request('mcpServer/resource/read', { threadId: thread.id, server, uri })
      assert.equal(resource.contents[0].mimeType, 'text/html;profile=mcp-app')
      assert.match(resource.contents[0].text, /Shared SSH terminal/)
      assert.match(resource.contents[0].text, /SSH 工作台/)
      const hosts = await request('mcpServer/tool/call', {
        threadId: thread.id, server, tool: 'list_hosts', arguments: {},
      })
      assert.equal(hosts.structuredContent?.status, 'OK', JSON.stringify(hosts.structuredContent))
      assert.equal(hosts.structuredContent.projectName, '中文项目 Sample Project')
      assert.deepEqual(hosts.structuredContent.hosts.map(({ id, name }) => ({ id, name })), [{ id: hostId, name: hostName }])
      const snapshot = await request('mcpServer/tool/call', {
        threadId: thread.id, server, tool: 'workbench_snapshot', arguments: {},
      })
      assert.equal(snapshot.structuredContent?.status, 'OK', JSON.stringify(snapshot.structuredContent))
      assert.equal(snapshot.structuredContent.projectRoot, project)
      assert.deepEqual(snapshot.structuredContent.hosts.filter(({ grantedToCurrent }) => grantedToCurrent)
        .map(({ id, name }) => ({ id, name })), [{ id: hostId, name: hostName }])
      const preference = await request('mcpServer/tool/call', {
        threadId: thread.id, server, tool: 'set_ui_preference', arguments: { language },
      })
      assert.deepEqual(preference.structuredContent, { language })
    } finally {
      responses.close()
      child.kill()
      await exit
    }
    const store = new HostStore(database, { readOnly: true })
    try {
      assert.equal(store.getSetting('v2.language'), language)
    } finally {
      store.close()
    }
    await stopBroker()
  }
})
