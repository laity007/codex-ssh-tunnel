import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { cp, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const run = promisify(execFile)
const scriptDir = dirname(fileURLToPath(import.meta.url))
const probeRoot = dirname(scriptDir)
const defaultCodexCandidates = [
  process.env.CODEX_SSH_P0_PROBE_CODEX,
  process.env.CODEX_SSH_TUNNEL_PROBE_CODEX,
  'C:\\Program Files\\WindowsApps\\OpenAI.Codex_26.1120.6357.0_x64__2p2nqsd0c76g0\\app\\resources\\codex.exe',
  'codex',
].filter(Boolean)

async function resolveCodex() {
  for (const candidate of defaultCodexCandidates) {
    try {
      const { stdout } = await run(candidate, ['--version'], { windowsHide: true })
      return { executable: candidate, version: stdout.trim() }
    } catch {
      // Try next candidate.
    }
  }
  throw new Error('Could not locate codex executable. Set CODEX_SSH_P0_PROBE_CODEX.')
}

function rpcClient(child, onServerRequest) {
  let nextId = 0
  const pending = new Map()
  const notifications = []
  const serverRequests = []
  const receiver = createInterface({ input: child.stdout })
  const send = (message) => {
    if (!child.stdin.writableEnded && !child.stdin.destroyed) {
      child.stdin.write(JSON.stringify(message) + '\n')
    }
  }
  child.stdin.on('error', () => {})

  receiver.on('line', (line) => {
    if (!line.trim()) return
    const message = JSON.parse(line)
    if (message.id !== undefined && typeof message.method === 'string') {
      serverRequests.push({ ts: Date.now(), method: message.method, params: message.params })
      void Promise.resolve(onServerRequest(message)).then(
        (result) => send({ id: message.id, result }),
        (error) => send({ id: message.id, error: { code: -32000, message: error?.message || 'Handler failed' } }),
      )
      return
    }
    if (message.id !== undefined && pending.has(message.id)) {
      const settle = pending.get(message.id)
      pending.delete(message.id)
      settle(message)
      return
    }
    if (typeof message.method === 'string') {
      notifications.push({ ts: Date.now(), ...message })
    }
  })

  return {
    notifications,
    serverRequests,
    send,
    request(method, params, timeoutMs = 30000) {
      const id = ++nextId
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id)
          reject(new Error(`App Server timed out in ${method}`))
        }, timeoutMs)
        timer.unref()
        pending.set(id, (message) => {
          clearTimeout(timer)
          resolve(message)
        })
        send({ id, method, params })
      })
    },
  }
}

async function startFixtureModel() {
  const requests = []
  let queuedToolCall = null
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/responses') {
      res.writeHead(404).end()
      return
    }
    let body = ''
    for await (const chunk of req) body += chunk
    const request = JSON.parse(body)
    requests.push(request)
    const lastUserIdx = request.input?.findLastIndex(({ type, role }) => type === 'message' && role === 'user') ?? -1
    const hasToolOutputThisTurn = request.input?.slice(lastUserIdx + 1).some(({ type }) => type === 'function_call_output')
    const serial = requests.length
    let item
    if (!hasToolOutputThisTurn && queuedToolCall) {
      const spec = queuedToolCall
      queuedToolCall = null
      const ns = request.tools?.find(({ type, tools }) =>
        type === 'namespace' && tools?.some(({ name }) => name === spec.toolName))
      item = {
        type: 'function_call',
        id: `fc_p0_${serial}`,
        call_id: `call_p0_${serial}`,
        ...(ns ? { namespace: ns.name } : spec.namespace ? { namespace: spec.namespace } : {}),
        name: spec.toolName,
        arguments: JSON.stringify(spec.args ?? {}),
      }
    } else {
      item = {
        type: 'message',
        id: `msg_p0_${serial}`,
        role: 'assistant',
        status: 'completed',
        content: [{ type: 'output_text', text: 'P0 fixture turn completed.', annotations: [] }],
      }
    }
    const response = { id: `resp_p0_${serial}`, status: 'completed', output: [item] }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    for (const event of [
      { type: 'response.created', response: { id: response.id, output: [] } },
      { type: 'response.output_item.added', output_index: 0, item },
      { type: 'response.output_item.done', output_index: 0, item },
      { type: 'response.completed', response },
    ]) res.write(`data: ${JSON.stringify(event)}\n\n`)
    res.end()
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    requests,
    queueToolCall(toolName, args = {}, namespace = undefined) {
      queuedToolCall = { toolName, args, namespace }
    },
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}

async function collectRolloutFiles(dir) {
  const results = []
  async function walk(current) {
    let entries
    try {
      entries = await readdir(current, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const full = join(current, entry.name)
      if (entry.isDirectory()) await walk(full)
      else if (entry.name.endsWith('.jsonl')) results.push(full)
    }
  }
  await walk(dir)
  return results
}

function findNeedles(text, needles) {
  return needles.filter((needle) => text.includes(needle))
}

async function runMode({ codex, enableMcpApps, approvalPolicy = 'on-request' }) {
  const scratch = await realpath(await mkdtemp(join(tmpdir(), 'codex-p0-run-')))
  const home = join(scratch, 'codex-home')
  const projectA = join(scratch, 'main', 'A')
  const projectB = join(scratch, 'main', 'B')
  const projectC = join(scratch, 'main', 'C')
  const worktreeA = join(scratch, 'wt', 'A')
  const configPath = join(scratch, 'p0-fixtures.json')
  const logPath = join(scratch, 'p0-probe-log.jsonl')
  const stagedMarketplace = join(scratch, 'marketplace')
  const model = await startFixtureModel()
  let child = null
  let childExit = null

  try {
    await Promise.all([
      mkdir(home, { recursive: true }),
      mkdir(projectA, { recursive: true }),
      mkdir(projectB, { recursive: true }),
      mkdir(projectC, { recursive: true }),
      mkdir(worktreeA, { recursive: true }),
    ])
    await cp(probeRoot, stagedMarketplace, {
      recursive: true,
      filter: (src) => !src.includes(`${join(probeRoot, 'results')}`),
    })
    const stagedMcpPath = join(stagedMarketplace, 'plugins', 'codex-ssh-p0-probe', '.mcp.json')
    const stagedMcp = JSON.parse(await readFile(stagedMcpPath, 'utf8'))
    stagedMcp.mcpServers.codex_ssh_p0_probe.command = process.execPath
    await writeFile(stagedMcpPath, JSON.stringify(stagedMcp, null, 2) + '\n')

    await writeFile(configPath, JSON.stringify({
      version: 1,
      projectA,
      projectB,
      projectC,
      codexExecutable: codex.executable,
    }, null, 2) + '\n')

    await writeFile(join(home, 'config.toml'), `
model = "fixture"
model_provider = "fixture"
approval_policy = "${approvalPolicy}"
web_search = "disabled"

[model_providers.fixture]
name = "Loopback P0 model"
base_url = "${model.url}"
wire_api = "responses"
requires_openai_auth = false
supports_websockets = false
`)

    const env = {
      ...process.env,
      CODEX_HOME: home,
      CODEX_SSH_P0_PROBE_CONFIG: configPath,
      CODEX_SSH_P0_PROBE_LOG: logPath,
      CODEX_SSH_P0_PROBE_CODEX: codex.executable,
    }
    await run(codex.executable, ['plugin', 'marketplace', 'add', stagedMarketplace], { env, windowsHide: true })
    await run(codex.executable, ['plugin', 'add', 'codex-ssh-p0-probe@codex-ssh-p0-probe-local'], { env, windowsHide: true })

    let elicitModeBehavior = 'accept'
    const capturedServerRequests = []
    let onElicitationSeen = null
    const appArgs = ['app-server', ...(enableMcpApps ? ['--enable', 'enable_mcp_apps'] : [])]
    child = spawn(codex.executable, appArgs, { env, windowsHide: true })
    let stderr = ''
    child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-8000) })
    childExit = once(child, 'exit')

    const rpc = rpcClient(child, async (req) => {
      capturedServerRequests.push({ method: req.method, params: req.params })
      if (req.method === 'mcpServer/elicitation/request') {
        if (onElicitationSeen) {
          const fn = onElicitationSeen
          onElicitationSeen = null
          await fn(req.params)
        }
        // Check if this is Codex's own MCP tool-approval elicitation vs our MCP server's elicitation/create
        if (req.params?._meta?.codex_approval_kind === 'mcp_tool_call') {
          return { action: 'accept', content: {} }
        }
        if (req.params?.mode === 'url' && req.params?.url) {
          await fetch(req.params.url + '/accept', { method: 'POST' })
          return { action: 'accept', content: null }
        }
        if (elicitModeBehavior === 'decline') return { action: 'decline', content: null }
        if (elicitModeBehavior === 'cancel') return { action: 'cancel', content: null }
        if (elicitModeBehavior === 'accept_secret') {
          return {
            action: 'accept',
            content: {
              confirm: true,
              note: 'p0-secret-check',
              secretProbe: 'P0_CANARY_ELICIT_SECRET_LINE1\nP0_CANARY_ELICIT_SECRET_LINE2',
            },
          }
        }
        return { action: 'accept', content: { confirm: true, note: 'p0-accept' } }
      }
      if (req.method === 'item/tool/requestUserInput') {
        return { answers: {} }
      }
      throw new Error(`Unhandled server request: ${req.method}`)
    })

    const requireOk = async (method, params) => {
      const res = await rpc.request(method, params)
      assert.ok(!res.error, `${method} failed: ${JSON.stringify(res.error)}\n${stderr}`)
      return res.result
    }
    const callTool = (threadId, tool, args = {}, meta) =>
      rpc.request('mcpServer/tool/call', {
        threadId,
        server: 'codex_ssh_p0_probe',
        tool,
        arguments: args,
        ...(meta ? { _meta: meta } : {}),
      })
    const awaitTurn = async (turnId) => {
      const deadline = Date.now() + 15000
      while (Date.now() < deadline) {
        const ev = rpc.notifications.find(({ method, params }) =>
          method === 'turn/completed' && params.turn.id === turnId)
        if (ev) return ev.params.turn
        await delay(40)
      }
      throw new Error(`Turn ${turnId} timed out`)
    }

    await requireOk('initialize', {
      clientInfo: { name: 'p0_probe_runner', version: '0.0.1' },
      capabilities: { experimentalApi: true },
    })
    rpc.send({ method: 'initialized' })

    const threadA = (await requireOk('thread/start', { cwd: projectA })).thread.id
    const threadB = (await requireOk('thread/start', { cwd: projectB })).thread.id
    const threadC = (await requireOk('thread/start', { cwd: projectC })).thread.id
    const threadWtA = (await requireOk('thread/start', { cwd: worktreeA })).thread.id
    const threadUnsaved = (await requireOk('thread/start', { cwd: projectA })).thread.id

    const unsavedCtx = await callTool(threadUnsaved, 'p0_probe_context', {})

    for (const threadId of [threadA, threadB, threadC, threadWtA]) {
      const { turn } = await requireOk('turn/start', {
        threadId,
        input: [{ type: 'text', text: 'Initialize thread for P0 probe.' }],
      })
      assert.equal((await awaitTurn(turn.id)).status, 'completed')
    }

    // 1. Inspect mcpServerStatus/list & resource/read
    const statusList = await requireOk('mcpServerStatus/list', { threadId: threadA, serverName: 'codex_ssh_p0_probe' })
    const serverEntry = statusList.data.find((s) => s.name === 'codex_ssh_p0_probe')
    const catalogTools = Object.values(serverEntry?.tools ?? {})
    const resourceRes = await requireOk('mcpServer/resource/read', {
      threadId: threadA,
      server: 'codex_ssh_p0_probe',
      uri: 'ui://codex-ssh-p0-probe/workbench',
    })
    const entry = catalogTools.find(({ name }) => name === 'p0_open_probe')
    assert.deepEqual(entry._meta['openai/ui'], { entrypoints: [{ type: 'thread' }] })
    const panelResource = resourceRes.contents.find(({ uri }) => uri === entry._meta.ui.resourceUri)
    assert.deepEqual(panelResource._meta['openai/ui'].availableDisplayModes, ['inline', 'fullscreen'])
    assert.match(panelResource.text, /id="btn-export"/)

    // 2. Inspect model-visible tools in /responses
    model.queueToolCall('p0_public_summary', {})
    const publicTurn = await requireOk('turn/start', {
      threadId: threadA,
      input: [{ type: 'text', text: 'Invoke p0_public_summary.' }],
    })
    await awaitTurn(publicTurn.turn.id)
    const modelPublicItem = rpc.notifications.findLast(({ method, params }) =>
      method === 'item/completed' && params.turnId === publicTurn.turn.id && params.item.type === 'mcpToolCall')?.params?.item
    const lastModelReq = model.requests.at(-1)
    const modelExposedTools = []
    for (const entry of lastModelReq?.tools ?? []) {
      if (entry.type === 'namespace') {
        for (const t of entry.tools ?? []) {
          if (t.name.startsWith('p0_')) modelExposedTools.push(`${entry.name}.${t.name}`)
        }
      } else if (entry.name?.includes('p0_')) {
        modelExposedTools.push(entry.name)
      }
    }

    // 3. Force model to emit function_call to a visibility:["app"] tool
    const nsName = lastModelReq?.tools?.find(({ type, tools }) =>
      type === 'namespace' && tools?.some(({ name }) => name.startsWith('p0_')))?.name
    model.queueToolCall('p0_app_only_catalog', { contentMode: 'canary_text' }, nsName)
    const forcedAppTurn = await requireOk('turn/start', {
      threadId: threadA,
      input: [{ type: 'text', text: 'Try calling p0_app_only_catalog.' }],
    })
    await awaitTurn(forcedAppTurn.turn.id)
    const forcedAppReqInput = model.requests.at(-1)?.input ?? []
    const forcedAppOutput = forcedAppReqInput.findLast(({ type }) => type === 'function_call_output')

    model.queueToolCall('p0_show_probe', {})
    const panelTurn = await requireOk('turn/start', {
      threadId: threadA, input: [{ type: 'text', text: 'Show the P0 probe panel.' }],
    })
    await awaitTurn(panelTurn.turn.id)
    const panelItem = rpc.notifications.findLast(({ method, params }) =>
      method === 'item/completed' && params.turnId === panelTurn.turn.id && params.item.type === 'mcpToolCall')?.params.item
    assert.deepEqual(panelItem?.result?.structuredContent, { status: 'P0_PROBE_READY' })
    if (enableMcpApps) assert.equal(panelItem.mcpAppResourceUri, panelResource.uri)

    // 4. Direct mcpServer/tool/call tests (entrypoint, catalog, secret, meta spoofing)
    const openProbeRes = await callTool(threadA, 'p0_open_probe', {})
    const directPublicSummary = await callTool(threadB, 'p0_public_summary', {}, { threadId: threadA })
    const spoofedAppCatalog = await callTool(threadB, 'p0_app_only_catalog', { contentMode: 'empty' }, { threadId: threadA })
    const appCatalogEmpty = await callTool(threadA, 'p0_app_only_catalog', { contentMode: 'empty' })
    const appCatalogCanary = await callTool(threadB, 'p0_app_only_catalog', { contentMode: 'canary_text' })
    const secretSubmitRes = await callTool(threadA, 'p0_app_submit_secret', {
      label: 'p0-automated-secret',
      multilineSecret: 'P0_CANARY_APP_SECRET_LINE1\nP0_CANARY_APP_SECRET_LINE2',
    })

    // 5. Elicitation during model turn (approval_policy = on-request)
    elicitModeBehavior = 'accept_secret'
    model.queueToolCall('p0_model_elicit_probe', { mode: 'form', includeSecretField: true }, nsName)
    const modelElicitTurn = await requireOk('turn/start', {
      threadId: threadA,
      input: [{ type: 'text', text: 'Run p0_model_elicit_probe.' }],
    })
    await awaitTurn(modelElicitTurn.turn.id)
    const modelElicitItem = rpc.notifications.findLast(({ method, params }) =>
      method === 'item/completed' && params.turnId === modelElicitTurn.turn.id && params.item.type === 'mcpToolCall')?.params?.item

    // 6. Direct mcpServer/tool/call elicitation probes (form, secret-in-form, decline, cancel, openaiForm, url)
    elicitModeBehavior = 'accept'
    const directElicitForm = await callTool(threadA, 'p0_app_elicit_probe', { mode: 'form' })
    elicitModeBehavior = 'accept_secret'
    const directElicitSecret = await callTool(threadA, 'p0_app_elicit_probe', { mode: 'form', includeSecretField: true })
    elicitModeBehavior = 'decline'
    const prepElicitDecline = await callTool(threadA, 'p0_prepare_pending', { hostId: 'p0-host-alpha', action: 'revoke', ttlMs: 120000 })
    const declinedPendingId = prepElicitDecline.result?.structuredContent?.pendingId
    const directElicitDecline = await callTool(threadA, 'p0_app_elicit_probe', { mode: 'form', pendingId: declinedPendingId })
    const replayAfterDecline = await callTool(threadA, 'p0_commit_pending', { pendingId: declinedPendingId, decision: 'accept' })
    elicitModeBehavior = 'cancel'
    const directElicitCancel = await callTool(threadA, 'p0_app_elicit_probe', { mode: 'form' })
    elicitModeBehavior = 'accept'
    const directElicitOpenaiForm = await callTool(threadA, 'p0_app_elicit_probe', { mode: 'openaiForm' })
    const directElicitUrl = await callTool(threadA, 'p0_app_elicit_probe', { mode: 'url' })

    // 7. One-time pending state machine (commit, replay, decline, expire, mid-flight project switch)
    const prepGrant = await callTool(threadA, 'p0_prepare_pending', { hostId: 'p0-host-gamma', action: 'grant', ttlMs: 120000 })
    const pendingGrantId = prepGrant.result?.structuredContent?.pendingId
    const firstCommit = await callTool(threadA, 'p0_commit_pending', { pendingId: pendingGrantId, decision: 'accept' })
    const replayCommit = await callTool(threadA, 'p0_commit_pending', { pendingId: pendingGrantId, decision: 'accept' })

    const prepDecline = await callTool(threadA, 'p0_prepare_pending', { hostId: 'p0-host-alpha', action: 'revoke', ttlMs: 120000 })
    const declineCommit = await callTool(threadA, 'p0_commit_pending', {
      pendingId: prepDecline.result?.structuredContent?.pendingId, decision: 'decline',
    })

    const prepExpire = await callTool(threadA, 'p0_prepare_pending', { hostId: 'p0-host-alpha', action: 'revoke', ttlMs: 25 })
    await delay(80)
    const expireCommit = await callTool(threadA, 'p0_commit_pending', {
      pendingId: prepExpire.result?.structuredContent?.pendingId, decision: 'accept',
    })

    // 8. Mid-flight project switch (prepare pending in A, then switch threadA cwd to project B, then attempt commit)
    const prepSwitch = await callTool(threadA, 'p0_prepare_pending', { hostId: 'p0-host-alpha', action: 'revoke', ttlMs: 120000 })
    const switchPendingId = prepSwitch.result?.structuredContent?.pendingId
    const switchStarted = Date.now()
    const { turn: switchTurn } = await requireOk('turn/start', {
      threadId: threadA,
      cwd: projectB,
      input: [{ type: 'text', text: 'Switch threadA working directory to project B.' }],
    })
    await awaitTurn(switchTurn.id)
    const switchCompletedAt = Date.now()
    const ctxAfterSwitchA = await callTool(threadA, 'p0_probe_context', {})
    const threadReadReflectMs = Date.now() - switchCompletedAt
    const midSwitchCommit = await callTool(threadA, 'p0_commit_pending', { pendingId: switchPendingId, decision: 'accept' })

    // Also test mid-elicitation turn/start cwd change if model elicitation fired
    let midModelElicitSwitchStatus = 'SKIPPED_NO_SERVER_ELICITATION'
    let midTurnCwdProbe = null
    const prepModelSwitch = await callTool(threadB, 'p0_prepare_pending', { hostId: 'p0-host-alpha', action: 'revoke', ttlMs: 120000 })
    const modelSwitchPendingId = prepModelSwitch.result?.structuredContent?.pendingId
    elicitModeBehavior = 'accept'
    const attemptSwitchDuringElicit = async () => {
      try {
        const res = await rpc.request('turn/start', {
          threadId: threadB,
          cwd: projectC,
          input: [{ type: 'text', text: 'Switch threadB to C during active elicitation.' }],
        }, 3000)
        midTurnCwdProbe = res.error ? { rejected: res.error.message } : { startedTurnId: res.result?.turn?.id ?? null }
      } catch (err) {
        midTurnCwdProbe = { timedOutOrError: err.message }
      }
    }
    onElicitationSeen = async (elicitParams) => {
      if (elicitParams?._meta?.codex_approval_kind === 'mcp_tool_call') {
        onElicitationSeen = attemptSwitchDuringElicit
        return
      }
      await attemptSwitchDuringElicit()
    }
    model.queueToolCall('p0_model_elicit_probe', { mode: 'form', pendingId: modelSwitchPendingId }, nsName)
    const midModelTurn = await requireOk('turn/start', {
      threadId: threadB,
      input: [{ type: 'text', text: 'Run p0_model_elicit_probe with pendingId.' }],
    })
    await awaitTurn(midModelTurn.turn.id)
    const midModelItem = rpc.notifications.findLast(({ method, params }) =>
      method === 'item/completed' && params.turnId === midModelTurn.turn.id && params.item.type === 'mcpToolCall')?.params?.item
    if (midModelItem) midModelElicitSwitchStatus = {
      itemStatus: midModelItem.result?.structuredContent?.status ?? midModelItem.error ?? 'UNKNOWN',
      midTurnCwdProbe,
    }

    const ctxWtA = await callTool(threadWtA, 'p0_probe_context', {})
    const ctxC = await callTool(threadC, 'p0_probe_context', {})

    // Final turn on threadA to inspect model input after all operations
    const inspectTurnA = await requireOk('turn/start', {
      threadId: threadA,
      input: [{ type: 'text', text: 'Summarize state without calling tools.' }],
    })
    await awaitTurn(inspectTurnA.turn.id)
    const nextModelInputA = JSON.stringify(model.requests.at(-1)?.input ?? [])

    const readThreadA = await requireOk('thread/read', { threadId: threadA, includeTurns: true })
    const readThreadB = await requireOk('thread/read', { threadId: threadB, includeTurns: true })
    const itemsThreadA = await requireOk('thread/items/list', { threadId: threadA, limit: 100 })
    const itemsThreadB = await requireOk('thread/items/list', { threadId: threadB, limit: 100 })
    const rolloutFiles = await collectRolloutFiles(join(home, 'sessions'))
    const rolloutText = (await Promise.all(rolloutFiles.map((f) => readFile(f, 'utf8')))).join('\n')
    const probeLogText = await readFile(logPath, 'utf8').catch(() => '')
    const probeLogLines = probeLogText.trim() ? probeLogText.trim().split(/\r?\n/).length : 0

    // 9. Restart App Server & resume threadA to verify persistent project switch
    child.stdin.end()
    await Promise.race([childExit, delay(1500)])
    if (!child.killed) child.kill()
    await Promise.race([childExit, delay(1500)])

    child = spawn(codex.executable, appArgs, { env, windowsHide: true })
    child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-8000) })
    childExit = once(child, 'exit')
    const rpc2 = rpcClient(child, async () => ({ action: 'decline', content: null }))
    const resInit2 = await rpc2.request('initialize', {
      clientInfo: { name: 'p0_probe_runner_resume', version: '0.0.1' },
      capabilities: { experimentalApi: true },
    })
    assert.ok(!resInit2.error)
    rpc2.send({ method: 'initialized' })
    const resumed = await rpc2.request('thread/resume', { threadId: threadA })
    assert.ok(!resumed.error, JSON.stringify(resumed.error))
    const ctxAfterRestartA = await rpc2.request('mcpServer/tool/call', {
      threadId: threadA,
      server: 'codex_ssh_p0_probe',
      tool: 'p0_probe_context',
      arguments: {},
    })

    const canaries = [
      'P0_CANARY_UNGRANTED_HOST_ALPHA',
      'P0_CANARY_OTHER_PROJECT_PATH_X',
      'P0_CANARY_KEY_PATH_ALPHA',
      'P0_CANARY_KEY_PATH_GAMMA',
      'P0_CANARY_APP_SECRET_LINE1',
      'P0_CANARY_ELICIT_SECRET_LINE1',
    ]

    const observedNotifications = [...new Set(rpc.notifications.map((n) => n.method))].sort()
    const threadSettingsEvents = rpc.notifications
      .filter((n) => n.method === 'thread/settings/updated')
      .map((n) => n.params)

    const report = {
      codexVersion: codex.version,
      enableMcpApps,
      approvalPolicy,
      discovery: {
        serverStatus: serverEntry?.runtimeStatus ?? null,
        totalToolsAdvertised: catalogTools.length,
        appOnlyToolsMetaPreserved: catalogTools
          .filter((t) => t._meta?.ui?.visibility?.includes('app'))
          .map((t) => t.name)
          .sort(),
        resourceMimeType: resourceRes.contents?.[0]?.mimeType ?? null,
        resourceLoadedBytes: resourceRes.contents?.[0]?.text?.length ?? 0,
      },
      modelToolExposure: {
        exposedToModelInResponses: modelExposedTools.sort(),
        appOnlyToolsHiddenFromModel: !modelExposedTools.some((n) =>
          ['p0_app_only_catalog', 'p0_probe_context', 'p0_app_elicit_probe', 'p0_app_submit_secret'].some((h) => n.endsWith(h))),
        forcedModelCallToAppOnlyOutput: forcedAppOutput?.output ?? null,
        modelCallMetaKeys: modelPublicItem?.result?.structuredContent?.metaKeys ?? null,
        directCallMetaKeys: directPublicSummary.result?.structuredContent?.metaKeys ?? null,
        spoofedMetaThreadResolvedLabel: {
          publicSummary: directPublicSummary.result?.structuredContent?.projectLabel ?? null,
          appCatalog: spoofedAppCatalog.result?.structuredContent?.projectLabel ?? null,
        },
      },
      directAppCallBehavior: {
        openProbeStatus: openProbeRes.result?.structuredContent?.status ?? null,
        unsavedThreadStatus: unsavedCtx.result?.structuredContent?.status ?? null,
        appCatalogEmptyContentAccepted: !appCatalogEmpty.error && !appCatalogEmpty.result?.isError &&
          appCatalogEmpty.result?.structuredContent?.hosts?.length === 3,
        appCatalogCanaryTextOk: !appCatalogCanary.error && !appCatalogCanary.result?.isError,
        secretSubmitStatus: secretSubmitRes.result?.structuredContent?.status ?? null,
      },
      elicitationBehavior: {
        mcpInitializeCapabilities: ctxWtA.result?.structuredContent?.clientCapabilities ?? null,
        capturedServerRequests: capturedServerRequests.map((r) => ({
          method: r.method,
          mode: r.params?.mode ?? null,
          turnId: r.params?.turnId ?? null,
          approvalKind: r.params?._meta?.codex_approval_kind ?? null,
          message: r.params?.message ?? null,
        })),
        modelTurnElicitResult: modelElicitItem?.result?.structuredContent ?? modelElicitItem?.error ?? null,
        directFormAction: directElicitForm.result?.structuredContent?.action ?? directElicitForm.error ?? null,
        directSecretResult: directElicitSecret.result?.structuredContent ?? directElicitSecret.error ?? null,
        directDeclineAction: directElicitDecline.result?.structuredContent?.action ?? directElicitDecline.error ?? null,
        replayAfterDeclineStatus: replayAfterDecline.result?.structuredContent?.status ?? null,
        directCancelAction: directElicitCancel.result?.structuredContent?.action ?? directElicitCancel.error ?? null,
        directOpenaiFormAction: directElicitOpenaiForm.result?.structuredContent?.action ?? directElicitOpenaiForm.error ?? null,
        directUrlResult: directElicitUrl.result?.structuredContent ?? directElicitUrl.error ?? null,
      },
      pendingStateMachine: {
        firstCommitStatus: firstCommit.result?.structuredContent?.status ?? null,
        replayRejectedStatus: replayCommit.result?.structuredContent?.status ?? null,
        declineStatus: declineCommit.result?.structuredContent?.status ?? null,
        expiredRejectedStatus: expireCommit.result?.structuredContent?.status ?? null,
        threadAResolvedAfterSwitch: ctxAfterSwitchA.result?.structuredContent?.projectLabel ?? null,
        threadAResolvedAfterRestart: ctxAfterRestartA.result?.structuredContent?.projectLabel ?? null,
        threadAGrantsInB: ctxAfterSwitchA.result?.structuredContent?.grantedHostIds ?? null,
        midSwitchRejectedStatus: midSwitchCommit.result?.structuredContent?.status ?? null,
        midModelElicitSwitchStatus,
        switchTurnDurationMs: switchCompletedAt - switchStarted,
        threadReadAfterSwitchMs: threadReadReflectMs,
      },
      projectIsolation: {
        sameNameWorktreeLabel: ctxWtA.result?.structuredContent?.projectLabel ?? null,
        sameNameWorktreeGrants: ctxWtA.result?.structuredContent?.grantedHostIds ?? null,
        zeroGrantProjectLabel: ctxC.result?.structuredContent?.projectLabel ?? null,
        zeroGrantProjectGrants: ctxC.result?.structuredContent?.grantedHostIds ?? null,
        observedNotifications,
        projectOrThreadNotifications: observedNotifications.filter((m) => /project|context|cwd|thread/i.test(m)),
        threadSettingsEvents,
      },
      leakageAudit: {
        inModelNextTurnInput: findNeedles(nextModelInputA, canaries),
        inThreadReadA: findNeedles(JSON.stringify(readThreadA), canaries),
        inThreadReadB: findNeedles(JSON.stringify(readThreadB), canaries),
        inThreadItemsA: findNeedles(JSON.stringify(itemsThreadA), canaries),
        inThreadItemsB: findNeedles(JSON.stringify(itemsThreadB), canaries),
        inAppServerNotifications: findNeedles(JSON.stringify(rpc.notifications), canaries),
        inAppServerStderr: findNeedles(stderr, canaries),
        inRolloutJsonl: findNeedles(rolloutText, canaries),
        inProbeDiagnosticLog: findNeedles(probeLogText, canaries),
        probeLogLines,
        rolloutFileCount: rolloutFiles.length,
      },
    }

    assert.equal(report.modelToolExposure.appOnlyToolsHiddenFromModel, true)
    assert.equal(report.modelToolExposure.spoofedMetaThreadResolvedLabel.publicSummary, 'B')
    assert.equal(report.modelToolExposure.spoofedMetaThreadResolvedLabel.appCatalog, 'B')
    assert.equal(report.directAppCallBehavior.openProbeStatus, 'P0_PROBE_READY')
    assert.equal(report.directAppCallBehavior.unsavedThreadStatus, 'HOST_CHAT_NOT_SAVED')
    assert.equal(report.pendingStateMachine.firstCommitStatus, 'COMMITTED')
    assert.equal(report.pendingStateMachine.replayRejectedStatus, 'CONFIRMATION_ALREADY_USED')
    assert.equal(report.elicitationBehavior.replayAfterDeclineStatus, 'CONFIRMATION_ALREADY_USED')
    assert.equal(report.pendingStateMachine.declineStatus, 'DECLINED')
    assert.equal(report.pendingStateMachine.expiredRejectedStatus, 'CONFIRMATION_EXPIRED')
    assert.equal(report.pendingStateMachine.threadAResolvedAfterSwitch, 'B')
    assert.equal(report.pendingStateMachine.threadAResolvedAfterRestart, 'B')
    assert.equal(report.pendingStateMachine.midSwitchRejectedStatus, 'HOST_PROJECT_CHANGED')
    assert.deepEqual(report.projectIsolation.sameNameWorktreeGrants, [])
    assert.deepEqual(report.projectIsolation.zeroGrantProjectGrants, [])
    assert.ok(report.leakageAudit.probeLogLines > 0)
    for (const [k, v] of Object.entries(report.leakageAudit)) {
      if (Array.isArray(v)) assert.deepEqual(v, [], `Unexpected canary leak in ${k}`)
    }
    return report
  } finally {
    if (child) {
      child.stdin.end()
      await Promise.race([childExit, delay(1500)])
      if (!child.killed) child.kill()
      await Promise.race([childExit, delay(1500)])
    }
    await model.close()
    await rm(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 }).catch(() => {})
  }
}

const codex = await resolveCodex()
const results = []
for (const scenario of [
  { enableMcpApps: false, approvalPolicy: 'on-request' },
  { enableMcpApps: true, approvalPolicy: 'on-request' },
  { enableMcpApps: true, approvalPolicy: 'never' },
]) {
  results.push(await runMode({ codex, ...scenario }))
}
console.log(JSON.stringify({ generatedAt: new Date().toISOString(), results }, null, 2))
