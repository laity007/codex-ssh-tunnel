import assert from 'node:assert/strict'
import { execFile, fork, spawn } from 'node:child_process'
import { copyFile, cp, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { loadBrokerKey } from '../plugins/codex-ssh-tunnel/core/broker-config.mjs'
import { HostStore } from '../plugins/codex-ssh-tunnel/core/host-store.mjs'
import { openAuthorizedConnection } from '../plugins/codex-ssh-tunnel/core/ssh-connection.mjs'
import { newFixtureKey, startLoopbackSsh } from './fixtures/loopback-ssh.mjs'
import { createSftpFixture } from './fixtures/sftp-fixture.mjs'

const codex = process.env.CODEX_SSH_TUNNEL_PROBE_CODEX || 'codex'
const repo = dirname(dirname(fileURLToPath(import.meta.url)))
const run = promisify(execFile)
const serverName = 'codex_ssh_tunnel'
const marketplaceName = 'codex-ssh-tunnel-local'
const marker = 'M0_PROJECT_A_SESSION'
const sessionId = 'm0-demo-session'
const workbenchURI = 'ui://codex-ssh-tunnel/m0-workbench'

function rpcClient(child) {
  let nextId = 0
  const pending = new Map()
  const events = []
  const receiver = createInterface({ input: child.stdout })
  const send = (message) => child.stdin.write(JSON.stringify(message) + '\n')
  receiver.on('line', (line) => {
    const message = JSON.parse(line)
    const done = pending.get(message.id)
    if (done) {
      pending.delete(message.id)
      done(message)
    } else if (message.method) {
      events.push(message)
    }
  })
  return {
    events,
    send,
    request(method, params) {
      const id = ++nextId
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id)
          reject(new Error(`App Server timed out in ${method}`))
        }, 32000)
        pending.set(id, (message) => {
          clearTimeout(timer)
          resolve(message)
        })
        send({ id, method, params })
      })
    },
  }
}

async function fixtureModel(t) {
  const requests = []
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/responses') {
      res.writeHead(404).end()
      return
    }
    let body = ''
    for await (const chunk of req) body += chunk
    const request = JSON.parse(body)
    requests.push(request)
    const namespace = request.tools?.find(({ type, tools }) => type === 'namespace' &&
      tools?.some(({ name }) => name === 'list_demo_hosts'))
    const lastUser = request.input?.findLastIndex(({ type, role }) => type === 'message' && role === 'user')
    const call = !request.input?.slice(lastUser + 1).some(({ type }) => type === 'function_call_output') && namespace
    const serial = requests.length
    const item = call ? {
      type: 'function_call', id: `fc_probe_${serial}`, call_id: `call_probe_${serial}`,
      namespace: namespace.name, name: 'list_demo_hosts', arguments: '{}',
    } : {
      type: 'message', id: `msg_probe_${serial}`, role: 'assistant', status: 'completed',
      content: [{ type: 'output_text', text: 'Probe completed.', annotations: [] }],
    }
    const response = { id: `resp_probe_${serial}`, status: 'completed', output: [item] }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    for (const event of [
      { type: 'response.created', response: { id: response.id, output: [] } },
      { type: 'response.output_item.added', output_index: 0, item },
      { type: 'response.output_item.done', output_index: 0, item },
      { type: 'response.completed', response },
    ]) res.write(`data: ${JSON.stringify(event)}\n\n`)
    res.end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  return { url: `http://127.0.0.1:${server.address().port}`, requests }
}

async function awaitTurn(rpc, turnId) {
  const deadline = Date.now() + 15000
  while (Date.now() < deadline) {
    const event = rpc.events.find(({ method, params }) =>
      method === 'turn/completed' && params.turn.id === turnId)
    if (event) return event.params.turn
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error('The fixture turn did not complete')
}

test('the clean Codex profile completes SSH, SFTP, upgrade, rollback and uninstall',
  { timeout: 120000 }, async (t) => {
    const scratch = await realpath(await mkdtemp(join(tmpdir(), 'codex-ssh-host-')))
    const home = join(scratch, 'home')
    const projectA = join(scratch, 'A')
    const projectB = join(scratch, 'B')
    const configPath = join(scratch, 'fixtures.json')
    let child
    let exit
    let service
    let serviceExit
    let sshFixture
    let sftpFixture
    t.after(async () => {
      if (child) {
        child.kill()
        await exit
      }
      if (service?.connected) service.disconnect()
      if (serviceExit) await serviceExit
      if (sshFixture) await sshFixture.close()
      await rm(scratch, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 })
    })
    const fixture = await fixtureModel(t)
    await Promise.all([mkdir(home), mkdir(projectA), mkdir(projectB)])
    let savedHost
    if (process.platform === 'win32') {
      const localStore = join(scratch, 'AppData', 'Local', 'codex-ssh-tunnel')
      await mkdir(localStore, { recursive: true })
      const privateKey = newFixtureKey()
      const identityFile = join(scratch, 'private-key-fixture')
      await writeFile(identityFile, privateKey)
      sftpFixture = createSftpFixture()
      sshFixture = await startLoopbackSsh({ privateKey, sftp: sftpFixture })
      const database = new HostStore(join(localStore, 'hosts.sqlite'))
      try {
        if (isAbsolute(codex)) database.setCodexExecutable(codex)
        savedHost = database.saveHost({
          name: 'Project A host', host: sshFixture.host, port: sshFixture.port, username: sshFixture.username,
          identityFile,
        })
        database.grant(projectA, savedHost)
        await assert.rejects(() => openAuthorizedConnection({
          store: database, lease: database.connection(projectA, savedHost),
        }), { code: 'HOST_KEY_UNCONFIRMED' })
        const fingerprint = database.pendingFingerprints()[0]
        database.confirmFingerprint(fingerprint.id, fingerprint.fingerprint)
      } finally {
        database.close()
      }
    }
    await writeFile(configPath, JSON.stringify({ version: 1, projectA, projectB }))
    await writeFile(join(home, 'config.toml'), `
model = "fixture"
model_provider = "fixture"
approval_policy = "never"
web_search = "disabled"

[model_providers.fixture]
name = "Loopback probe model"
base_url = "${fixture.url}"
wire_api = "responses"
requires_openai_auth = false
supports_websockets = false
`)
    const env = {
      ...process.env, CODEX_HOME: home, CODEX_SSH_TUNNEL_PROBE_CONFIG: configPath,
      CODEX_SSH_TUNNEL_ENABLE_PROBE: '1',
    }
    if (savedHost) env.USERPROFILE = scratch
    const suppliedMarketplace = process.env.CODEX_SSH_TUNNEL_TEST_MARKETPLACE
    const marketplace = suppliedMarketplace || (await run(process.execPath, [
      resolve(repo, 'scripts', 'stage-plugin.mjs'), join(scratch, 'marketplaces'),
    ], { windowsHide: true })).stdout.trim()
    const windowsPowerShell = process.platform === 'win32'
      ? join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe') : null
    const pluginManifest = (root) => join(root, 'plugins', 'codex-ssh-tunnel', '.codex-plugin', 'plugin.json')
    const runSetup = (root, name) => run(windowsPowerShell, ['-NoProfile', '-NonInteractive', '-File',
      join(root, name), '-CodexExecutable', codex], { env, windowsHide: true })
    const registeredMarketplace = async () => {
      const result = await run(codex, ['plugin', 'marketplace', 'list', '--json'], { env, windowsHide: true })
      return JSON.parse(result.stdout).marketplaces.find(({ name }) => name === marketplaceName)
    }
    let previousMarketplace
    if (windowsPowerShell) {
      previousMarketplace = process.env.CODEX_SSH_TUNNEL_TEST_PREVIOUS_MARKETPLACE
      if (!previousMarketplace) {
        previousMarketplace = join(scratch, 'previous-marketplace')
        await cp(marketplace, previousMarketplace, { recursive: true })
        const previousManifestPath = pluginManifest(previousMarketplace)
        const manifest = JSON.parse(await readFile(previousManifestPath, 'utf8'))
        await writeFile(previousManifestPath, JSON.stringify({ ...manifest, version: '0.0.0-test' }))
      }
      await runSetup(previousMarketplace, 'Install-Windows.ps1')
    } else {
      await run(codex, ['plugin', 'marketplace', 'add', marketplace], { env, windowsHide: true })
      await run(codex, ['plugin', 'add', 'codex-ssh-tunnel@codex-ssh-tunnel-local'], { env, windowsHide: true })
    }
    const startService = async (root) => {
      const serviceProgram = join(root, 'plugins', 'codex-ssh-tunnel', 'core', 'broker-service.mjs')
      service = fork(serviceProgram, [], { env, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] })
      serviceExit = once(service, 'exit')
      const ready = await Promise.race([
        once(service, 'message').then(([message]) => message.ready),
        serviceExit.then(() => false),
      ])
      assert.equal(ready, true, 'The packaged broker must initialize')
    }
    if (savedHost) await startService(previousMarketplace)
    let stderr = ''
    let rpc
    const requireResult = async (method, params) => {
      const body = await rpc.request(method, params)
      assert.ok(!body.error, JSON.stringify(body.error) + '\n' + stderr)
      return body.result
    }
    const startApp = async () => {
      child = spawn(codex, ['app-server', '--enable', 'enable_mcp_apps'], { env, windowsHide: true })
      child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-12000) })
      exit = once(child, 'exit')
      rpc = rpcClient(child)
      await requireResult('initialize', {
        clientInfo: { name: 'codex_ssh_tunnel_test', version: '0.1.0' },
        capabilities: { experimentalApi: true },
      })
      rpc.send({ method: 'initialized' })
    }
    await startApp()
    const threadA = (await requireResult('thread/start', { cwd: projectA })).thread.id
    const threadB = (await requireResult('thread/start', { cwd: projectB })).thread.id
    const threadC = savedHost ? (await requireResult('thread/start', { cwd: projectA })).thread.id : null
    const call = (threadId, tool, args = {}, meta) => rpc.request('mcpServer/tool/call', {
      threadId, server: serverName, tool, arguments: args, _meta: meta,
    })
    const data = (body) => {
      assert.ok(!body.error, JSON.stringify(body.error) + '\n' + stderr)
      assert.ok(!body.result?.isError, JSON.stringify(body.result))
      return body.result.structuredContent
    }
    const verifyBlankProjects = async (draftA, draftB) => {
      const callsBefore = fixture.requests.length
      const initialA = data(await call(draftA, 'list_hosts'))
      assert.equal(initialA.status, 'OK', 'An empty project chat must load its existing grant')
      assert.equal(initialA.projectName, 'A')
      assert.deepEqual(initialA.hosts.map(({ id }) => id), [savedHost])
      const snapshotA = data(await call(draftA, 'workbench_snapshot'))
      assert.equal(snapshotA.projectRoot, projectA)
      assert.deepEqual(snapshotA.hosts.filter(({ grantedToCurrent }) => grantedToCurrent).map(({ id }) => id), [savedHost])
      const draftSession = data(await call(draftA, 'create_session', { hostId: savedHost, mode: 'new' }))
      assert.equal(draftSession.state, 'connected')

      const otherProject = { sandboxCwd: pathToFileURL(projectA).href }
      const callerMeta = {
        threadId: draftA,
        'codex/sandbox-state': otherProject,
        'codex/sandbox-state-meta': otherProject,
        'codex/sandbox-launcher': { codexExecutable: join(scratch, 'caller-provided-codex.exe') },
      }
      assert.deepEqual(data(await call(draftB, 'list_hosts', {}, callerMeta)),
        { status: 'OK', hosts: [], projectName: 'B' })
      const snapshotB = data(await call(draftB, 'workbench_snapshot', {}, callerMeta))
      assert.equal(snapshotB.projectRoot, projectB)
      assert.equal(snapshotB.hosts.some(({ grantedToCurrent }) => grantedToCurrent), false)
      const denied = await call(draftB, 'create_session', { hostId: savedHost }, callerMeta)
      assert.equal(denied.result?.isError, true)
      assert.equal(denied.result?.structuredContent?.status, 'HOST_NOT_AUTHORIZED')
      const deniedSession = await call(draftB, 'read_session', { sessionId: draftSession.id }, callerMeta)
      assert.equal(deniedSession.result?.structuredContent?.status, 'SSH_SESSION_NOT_FOUND')
      assert.equal(data(await call(draftA, 'close_session', { sessionId: draftSession.id })).closed, true)
      assert.equal(fixture.requests.length, callsBefore, 'No model turn is needed to identify the project')
    }
    if (savedHost && !process.env.CODEX_SSH_TUNNEL_TEST_PREVIOUS_MARKETPLACE) {
      await verifyBlankProjects(threadA, threadB)
    }
    for (const threadId of [threadA, threadB, threadC].filter(Boolean)) {
      const { turn } = await requireResult('turn/start', {
        threadId, input: [{ type: 'text', text: 'Check which SSH fixture hosts this project can see.' }],
      })
      assert.equal((await awaitTurn(rpc, turn.id)).status, 'completed')
    }
    const hostsA = data(await call(threadA, 'list_demo_hosts'))
    const hostsB = data(await call(threadB, 'list_demo_hosts'))
    let sessionBeforeMove
    assert.equal(hostsA.status, 'AUTHORIZED')
    assert.equal(hostsA.hosts.length, 1)
    assert.equal(hostsB.status, 'PROJECT_NOT_AUTHORIZED')
    assert.deepEqual(hostsB.hosts, [])
    if (savedHost) {
      const authorized = data(await call(threadA, 'list_hosts'))
      assert.equal(authorized.status, 'OK')
      assert.equal(authorized.hosts[0]?.id, savedHost)
      assert.equal(authorized.hosts[0]?.identityFile, undefined)
      assert.deepEqual(data(await call(threadB, 'list_hosts')), { status: 'OK', hosts: [], projectName: 'B' })
      const opened = data(await call(threadA, 'create_session', { hostId: savedHost }))
      assert.equal(opened.state, 'connected')
      const sessionRef = { sessionId: opened.id }
      const deniedRead = await call(threadB, 'read_session', sessionRef)
      assert.equal(deniedRead.result?.structuredContent?.status, 'SSH_SESSION_NOT_FOUND')
      assert.equal(deniedRead.result?.isError, true)
      const sent = data(await call(threadA, 'send_input', { ...sessionRef, input: 'M2 shared marker\r' }))
      assert.equal(sent.acceptedBytes, 17)
      let output
      for (let attempt = 0; attempt < 5; attempt++) {
        output = data(await call(threadA, 'read_session', sessionRef))
        if (output.text.includes('M2 shared marker')) break
      }
      assert.match(output.text, /M2 shared marker\r\n/)
      const [fromFirst, fromSecond] = await Promise.all([
        call(threadA, 'read_session', sessionRef), call(threadC, 'read_session', sessionRef),
      ])
      assert.equal(data(fromFirst).text, data(fromSecond).text)
      assert.equal(data(fromFirst).generation, data(fromSecond).generation)
      const exec = data(await call(threadA, 'exec', { ...sessionRef, command: 'fixture-fail' }))
      assert.equal(exec.exitCode, 23)
      assert.equal(exec.success, false)
      await writeFile(join(projectA, 'sample 中文.bin'), Buffer.from([0, 255, 58, 10, 0]))
      const uploaded = data(await call(threadA, 'sftp_upload', {
        ...sessionRef, localPath: 'sample 中文.bin', remotePath: '/sample 中文.bin',
      }))
      assert.equal(uploaded.bytes, 5)
      const downloaded = data(await call(threadA, 'sftp_download', {
        ...sessionRef, localPath: 'copy 中文.bin', remotePath: '/sample 中文.bin',
      }))
      assert.equal(downloaded.bytes, 5)
      assert.deepEqual(await readFile(join(projectA, 'copy 中文.bin')), Buffer.from([0, 255, 58, 10, 0]))
      const deniedFile = await call(threadB, 'sftp_list', { ...sessionRef, remotePath: '/' })
      assert.equal(deniedFile.result?.structuredContent?.status, 'SSH_SESSION_NOT_FOUND')
      assert.equal(data(await call(threadA, 'close_session', sessionRef)).closed, true)
      sessionBeforeMove = data(await call(threadA, 'create_session', { hostId: savedHost, mode: 'new' })).id
    }
    const forgedPath = await call(threadB, 'list_demo_hosts', { projectRoot: projectA })
    assert.ok(forgedPath.error || forgedPath.result?.isError)
    assert.equal(data(await call(threadA, 'read_demo_session', { sessionId })).marker, marker)
    assert.equal(data(await call(threadB, 'read_demo_session', { sessionId })).marker, undefined)

    const forgedMeta = await call(threadB, 'list_demo_hosts', {}, { threadId: threadA })
    assert.notEqual(forgedMeta.result?.structuredContent?.status, 'AUTHORIZED',
      'Caller-supplied metadata cannot select a different project')
    const opened = data(await call(threadA, 'open_ssh_workbench_probe'))
    assert.equal(opened.status, 'AUTHORIZED')
    const catalog = await requireResult('mcpServerStatus/list', {
      threadId: threadA, serverName,
    })
    const advertisedTool = Object.values(catalog.data[0].tools)
      .find(({ name }) => name === 'open_ssh_workbench_probe')
    const advertised = Object.values(catalog.data[0].tools).map(({ name }) => name)
    assert.ok(advertised.includes('open_ssh_workbench'))
    assert.deepEqual(advertised.filter((name) => name.startsWith('sftp_')).sort(), [
      'sftp_delete', 'sftp_download', 'sftp_list', 'sftp_mkdir', 'sftp_read_text',
      'sftp_rename', 'sftp_stat', 'sftp_upload', 'sftp_write_text',
    ])
    assert.equal(advertisedTool._meta.ui.resourceUri, workbenchURI)
    assert.deepEqual(advertisedTool._meta['openai/ui'].entrypoints, [{ type: 'thread' }])
    const resource = await requireResult('mcpServer/resource/read', {
      threadId: threadA, server: serverName, uri: workbenchURI,
    })
    assert.equal(resource.contents[0].mimeType, 'text/html;profile=mcp-app')
    assert.match(resource.contents[0].text, /SSH Workbench Probe/)
    const terminal = await requireResult('mcpServer/resource/read', {
      threadId: threadA, server: serverName, uri: 'ui://codex-ssh-tunnel/workbench',
    })
    assert.match(terminal.contents[0].text, /Shared SSH terminal/)
    assert.ok(terminal.contents[0].text.length > 300000, 'The packaged workbench includes xterm')

    const modelResults = rpc.events.flatMap(({ method, params }) =>
      method === 'item/completed' && params.item.type === 'mcpToolCall' ? [params.item] : [])
    assert.equal(modelResults.length, threadC ? 3 : 2,
      'Loopback model issued a normal MCP tool call on every thread: ' +
      JSON.stringify(fixture.requests.map(({ tools, input }) => ({
        tools: tools?.map(({ name, type, tools }) => [type, name, tools?.map(({ name }) => name)]),
        input: input?.map(({ type }) => type),
      }))))
    assert.deepEqual(modelResults.map(({ result }) => result?.structuredContent?.project), threadC ? ['A', 'B', 'A'] : ['A', 'B'])
    assert.deepEqual(modelResults.map(({ result }) => result?.structuredContent?.status),
      threadC ? ['AUTHORIZED', 'PROJECT_NOT_AUTHORIZED', 'AUTHORIZED'] : ['AUTHORIZED', 'PROJECT_NOT_AUTHORIZED'])
    assert.ok(fixture.requests.length >= 4)

    const { turn: moved } = await requireResult('turn/start', {
      threadId: threadA, cwd: projectB,
      input: [{ type: 'text', text: 'Check the fixture hosts after changing this chat to project B.' }],
    })
    assert.equal((await awaitTurn(rpc, moved.id)).status, 'completed')
    const movedModelCall = rpc.events.findLast(({ method, params }) =>
      method === 'item/completed' && params.turnId === moved.id && params.item.type === 'mcpToolCall')
    assert.equal(movedModelCall?.params.item.result?.structuredContent?.status, 'PROJECT_NOT_AUTHORIZED')
    const afterMove = data(await call(threadA, 'read_demo_session', { sessionId }))
    assert.equal(afterMove.marker, undefined, 'A session must no longer be accessible from a moved chat')
    assert.equal(afterMove.status, 'PROJECT_NOT_AUTHORIZED')
    if (sessionBeforeMove) {
      const reusedRoot = await call(threadA, 'read_session', { sessionId: sessionBeforeMove })
      assert.equal(reusedRoot.result?.structuredContent?.status, 'SSH_SESSION_NOT_FOUND',
        'The long-lived broker must reread the workspace after a chat moves')
      child.stdin.end()
      await exit
      await startApp()
      await requireResult('thread/resume', { threadId: threadC, cwd: projectA })
      const afterAppRestart = data(await call(threadC, 'list_sessions'))
      assert.ok(afterAppRestart.sessions.some(({ id }) => id === sessionBeforeMove))

      const persisted = data(await call(threadC, 'list_hosts'))
      assert.equal(persisted.hosts[0].id, savedHost)
      assert.equal(persisted.hosts[0].trusted, true)
      child.stdin.end()
      await exit
      for (const target of [marketplace, previousMarketplace]) {
        if (target === previousMarketplace) await runSetup(marketplace, 'Uninstall-Windows.ps1')
        await runSetup(target, 'Install-Windows.ps1')
        const stopped = await Promise.race([serviceExit, delay(5000, [], { ref: false })])
        assert.equal(stopped[0], 0, target === marketplace
          ? 'The upgrade must stop the previous package broker' : 'The rollback must stop the current package broker')
        assert.equal(await realpath((await registeredMarketplace()).root), await realpath(target))
        await startService(target)
        await startApp()
        await requireResult('thread/resume', { threadId: threadC, cwd: projectA })
        const expected = JSON.parse(await readFile(pluginManifest(target), 'utf8')).version
        const workbench = await requireResult('mcpServer/resource/read', {
          threadId: threadC, server: serverName, uri: 'ui://codex-ssh-tunnel/workbench',
        })
        assert.ok(workbench.contents[0].text.includes('data-version="' + expected + '"'))
        assert.deepEqual(data(await call(threadC, 'list_sessions')), { sessions: [] })
        assert.deepEqual(data(await call(threadC, 'list_hosts')).hosts, persisted.hosts)
        const activeSession = data(await call(threadC, 'create_session', { hostId: savedHost }))
        assert.equal(activeSession.state, 'connected')
        if (target === marketplace) {
          const freshA = (await requireResult('thread/start', { cwd: projectA })).thread.id
          const freshB = (await requireResult('thread/start', { cwd: projectB })).thread.id
          await verifyBlankProjects(freshA, freshB)
          await verifyDownloadRecovery(activeSession.id)
        }
        child.stdin.end()
        await exit
      }
      await runSetup(previousMarketplace, 'Uninstall-Windows.ps1')
      const [brokerCode] = await serviceExit
      assert.equal(brokerCode, 0, 'Uninstall must stop the active local service')
      assert.equal(await registeredMarketplace(), undefined)
      const database = join(scratch, 'AppData', 'Local', 'codex-ssh-tunnel', 'hosts.sqlite')
      const backup = join(scratch, 'hosts-backup.sqlite')
      const brokerKey = await loadBrokerKey(database)
      await copyFile(database, backup)
      const local = new HostStore(database)
      try {
        assert.deepEqual(local.listHosts(projectA), persisted.hosts)
        assert.equal(local.revoke(projectA, savedHost), true)
        assert.deepEqual(local.listHosts(projectA), [])
      } finally { local.close() }
      await copyFile(backup, database)
      const restored = new HostStore(database, { readOnly: true })
      try {
        assert.deepEqual(restored.listHosts(projectA), persisted.hosts)
        assert.ok((await loadBrokerKey(database)).equals(brokerKey), 'Backup must retain the DPAPI-protected broker key')
      } finally { restored.close() }
    }

    async function verifyDownloadRecovery(sessionId) {
      const localPath = 'copy 中文.bin'
      const originalBytes = await readFile(join(projectA, localPath))
      const remotePath = '/crash.bin'
      const remoteData = Buffer.alloc(96 * 1024, 0xb3)
      const download = { sessionId, remotePath, localPath, overwrite: true }
      // ssh2 can split one 32 KiB application read into multiple protocol reads.
      const partialBytes = 32 * 1024
      sftpFixture.set(remotePath, remoteData, { pauseAtOffset: partialBytes })
      const transfer = data(await call(threadC, 'start_file_transfer', { direction: 'download', ...download }))
      const progress = async () => data(await call(threadC, 'file_transfer_status', { transferId: transfer.id }))
      const partFiles = async () => (await readdir(projectA)).filter((name) => /^\.codex-ssh-.*\.part$/.test(name))
      let state = await progress()
      const deadline = Date.now() + 5000
      while (state.state === 'running' && state.bytes < partialBytes && Date.now() < deadline) {
        await delay(20)
        state = await progress()
      }
      assert.equal(state.state, 'running')
      assert.equal(state.bytes, partialBytes, 'Crash must occur during a partial download')

      const otherChat = (await requireResult('thread/start', { cwd: projectA })).thread.id
      const { turn } = await requireResult('turn/start', {
        threadId: otherChat, input: [{ type: 'text', text: 'Check which SSH fixture hosts this project can see.' }],
      })
      assert.equal((await awaitTurn(rpc, turn.id)).status, 'completed')
      const concurrent = { sessionId, remotePath: '/sample 中文.bin', localPath: 'concurrent 中文.bin' }
      assert.equal(data(await call(otherChat, 'sftp_download', concurrent)).bytes, originalBytes.length)
      assert.deepEqual(await readFile(join(projectA, concurrent.localPath)), originalBytes)
      const during = await progress()
      assert.equal(during.state, 'running')
      assert.equal(during.bytes, partialBytes)

      const pending = await partFiles()
      assert.equal(pending.length, 1)
      assert.equal((await stat(join(projectA, pending[0]))).size, partialBytes)
      assert.equal(service.kill('SIGKILL'), true)
      await serviceExit
      assert.deepEqual(await readFile(join(projectA, localPath)), originalBytes)
      assert.deepEqual(await partFiles(), pending)

      await startService(marketplace)
      assert.deepEqual(data(await call(threadC, 'list_sessions')), { sessions: [] })
      assert.equal((await call(threadC, 'read_session', { sessionId }))
        .result?.structuredContent?.status, 'SSH_SESSION_NOT_FOUND')
      const fresh = data(await call(threadC, 'create_session', { hostId: savedHost }))
      assert.equal(fresh.state, 'connected')
      sftpFixture.set(remotePath, remoteData)
      assert.equal(data(await call(threadC, 'sftp_download', { ...download, sessionId: fresh.id })).bytes, remoteData.length)
      assert.deepEqual(await readFile(join(projectA, localPath)), remoteData)
      assert.deepEqual(await partFiles(), pending, 'Retry must leave the original crash residue available for inspection')
      t.diagnostic('Two chats transferred concurrently. Broker crash preserved the old target and one partial file; retry succeeded.')
    }
  })
