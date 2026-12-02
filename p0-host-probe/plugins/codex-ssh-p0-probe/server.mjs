import { createHash, randomUUID } from 'node:crypto'
import { appendFile, mkdir, readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { createInterface } from 'node:readline'
import { CodexThreadReader, HostContextError, canonicalDirectory, hostThreadId } from './context.mjs'

const workbenchUri = 'ui://codex-ssh-p0-probe/workbench'
const mimeType = 'text/html;profile=mcp-app'
const workbenchResource = {
  uri: workbenchUri, name: 'SSH P0 Host Probe', mimeType,
  _meta: { 'openai/ui': { availableDisplayModes: ['inline', 'fullscreen'], preferredDisplayMode: 'inline' } },
}
const defaultConfigPath = join(homedir(), '.codex-ssh-tunnel', 'p0-fixtures.json')
const defaultLogPath = join(homedir(), '.codex-ssh-tunnel', 'p0-probe-log.jsonl')
const pluginMeta = JSON.parse(await readFile(new URL('./.codex-plugin/plugin.json', import.meta.url), 'utf8'))
const workbenchHtml = await readFile(new URL('./workbench.html', import.meta.url), 'utf8')
const reader = new CodexThreadReader()

const syntheticCatalog = [
  {
    id: 'p0-host-alpha',
    name: 'P0 Build Fixture (Alpha)',
    host: 'alpha.p0.invalid',
    port: 2222,
    username: 'p0user',
    authMethod: 'key',
    identityFile: 'C:\\synthetic\\P0_CANARY_KEY_PATH_ALPHA\\id_fake',
    version: 1,
    canaryTag: 'P0_CANARY_HOST_ALPHA',
  },
  {
    id: 'p0-host-beta',
    name: 'P0 Train Fixture (Beta)',
    host: 'beta.p0.invalid',
    port: 2223,
    username: 'p0user',
    authMethod: 'password',
    identityFile: null,
    version: 1,
    canaryTag: 'P0_CANARY_HOST_BETA',
  },
  {
    id: 'p0-host-gamma',
    name: 'P0 Archive Fixture (Ungranted Canary)',
    host: 'gamma.p0.invalid',
    port: 2224,
    username: 'p0user',
    authMethod: 'key',
    identityFile: 'C:\\synthetic\\P0_CANARY_KEY_PATH_GAMMA\\id_fake',
    version: 1,
    canaryTag: 'P0_CANARY_UNGRANTED_HOST_ALPHA',
  },
]

const grantsByRoot = new Map()
const pendingConfirmations = new Map()
const activeRequests = new Map()
const outboundRequests = new Map()
const initializedRoots = new Set()
let outboundSerial = 0
let clientInfo = null
let clientCapabilities = null
let clientProtocolVersion = null
let urlServer = null

function shaPrefix(value) {
  return createHash('sha256').update(String(value)).digest('hex').slice(0, 12)
}

function redactText(value) {
  return String(value).replace(/P0_CANARY_[A-Z0-9_]+/g, (match) => `[REDACTED:${shaPrefix(match)}]`)
}

function sanitizeForLog(value) {
  if (typeof value === 'string') return redactText(value)
  if (Array.isArray(value)) return value.map(sanitizeForLog)
  if (value && typeof value === 'object') {
    const out = {}
    for (const [k, v] of Object.entries(value)) {
      if (/secret|pem|password|multiline/i.test(k) && typeof v === 'string') {
        out[k] = `[REDACTED_SECRET:len=${v.length}:sha=${shaPrefix(v)}]`
      } else {
        out[k] = sanitizeForLog(v)
      }
    }
    return out
  }
  return value
}

async function logProbe(event, detail) {
  const path = process.env.CODEX_SSH_P0_PROBE_LOG || defaultLogPath
  try {
    await mkdir(dirname(path), { recursive: true })
    const line = JSON.stringify({
      ts: new Date().toISOString(),
      pid: process.pid,
      event,
      detail: sanitizeForLog(detail),
    }) + '\n'
    await appendFile(path, line, 'utf8')
  } catch {
    // Diagnostic log failure must not break probe responses.
  }
}

async function loadFixtureConfig() {
  const configPath = process.env.CODEX_SSH_P0_PROBE_CONFIG || defaultConfigPath
  try {
    const raw = JSON.parse(await readFile(configPath, 'utf8'))
    const projectA = raw?.projectA ? await canonicalDirectory(raw.projectA).catch(() => null) : null
    const projectB = raw?.projectB ? await canonicalDirectory(raw.projectB).catch(() => null) : null
    const projectC = raw?.projectC ? await canonicalDirectory(raw.projectC).catch(() => null) : null
    const codexExecutable = raw?.codexExecutable || process.env.CODEX_SSH_P0_PROBE_CODEX || 'codex'
    return { configured: true, configPath, projectA, projectB, projectC, codexExecutable }
  } catch {
    return {
      configured: false,
      configPath,
      projectA: null,
      projectB: null,
      projectC: null,
      codexExecutable: process.env.CODEX_SSH_P0_PROBE_CODEX || 'codex',
    }
  }
}

function ensureGrantsInitialized(config) {
  for (const [root, defaults] of [
    [config.projectA, ['p0-host-alpha', 'p0-host-beta']],
    [config.projectB, ['p0-host-beta']],
    [config.projectC, []],
  ]) {
    if (root && !initializedRoots.has(root)) {
      initializedRoots.add(root)
      grantsByRoot.set(root, new Set(defaults))
    }
  }
}

function projectLabel(root, config) {
  if (!root) return null
  if (root === config.projectA) return 'A'
  if (root === config.projectB) return 'B'
  if (root === config.projectC) return 'C'
  if (config.projectA && basename(root) === basename(config.projectA)) return `OTHER(${basename(root)})`
  return basename(root) || root
}

async function resolveThreadProject(meta) {
  const threadId = hostThreadId(meta)
  const config = await loadFixtureConfig()
  ensureGrantsInitialized(config)
  if (!threadId) return { ok: false, status: 'HOST_THREAD_MISSING', threadId: null, config }
  try {
    const info = await reader.read(threadId, config.codexExecutable)
    const canonicalRoot = await canonicalDirectory(info.cwd)
    if (!grantsByRoot.has(canonicalRoot)) grantsByRoot.set(canonicalRoot, new Set())
    return {
      ok: true,
      status: 'OK',
      threadId,
      canonicalRoot,
      projectName: basename(canonicalRoot) || canonicalRoot,
      projectLabel: projectLabel(canonicalRoot, config),
      config,
    }
  } catch (error) {
    const status = error instanceof HostContextError ? error.code : 'HOST_PROJECT_UNAVAILABLE'
    return { ok: false, status, threadId, config }
  }
}

function publicHostSummary(host) {
  return {
    id: host.id,
    name: host.name,
    host: host.host,
    port: host.port,
    username: host.username,
    authMethod: host.authMethod,
    version: host.version,
    trusted: true,
  }
}

function fullManagedCatalog(canonicalRoot) {
  const granted = grantsByRoot.get(canonicalRoot) ?? new Set()
  return {
    syntheticOtherProjectPath: 'C:\\synthetic\\P0_CANARY_OTHER_PROJECT_PATH_X',
    hosts: syntheticCatalog.map((host) => ({
      ...host,
      grantedToCurrentProject: granted.has(host.id),
      otherProjectsCount: host.id === 'p0-host-beta' ? 2 : 1,
    })),
  }
}

function writeMessage(message) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n')
}

function sendClientRequest(method, params, signal, timeoutMs = 120000) {
  const id = `p0-srv-${++outboundSerial}`
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      cleanup()
      reject(Object.assign(new Error('Cancelled while waiting for client response'), { code: 'REQUEST_CANCELLED' }))
    }
    const timer = setTimeout(() => {
      cleanup()
      reject(Object.assign(new Error('Client request timed out'), { code: 'CLIENT_REQUEST_TIMEOUT' }))
    }, timeoutMs)
    timer.unref()
    const cleanup = () => {
      clearTimeout(timer)
      outboundRequests.delete(id)
      signal?.removeEventListener('abort', onAbort)
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    outboundRequests.set(id, (response) => {
      cleanup()
      if (response.error) {
        const err = new Error(response.error.message || 'Client rejected request')
        err.code = 'CLIENT_REQUEST_ERROR'
        err.rpcError = response.error
        reject(err)
      } else {
        resolve(response.result)
      }
    })
    writeMessage({ id, method, params })
  })
}

async function ensureUrlServer() {
  if (urlServer) return urlServer
  const sessions = new Map()
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    const parts = url.pathname.split('/').filter(Boolean)
    if (parts[0] !== 'elicit' || !parts[1]) {
      res.writeHead(404).end('Not found')
      return
    }
    const entry = sessions.get(parts[1])
    if (!entry) {
      res.writeHead(404).end('Expired or unknown elicitation')
      return
    }
    if (req.method === 'GET' && parts.length === 2) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      res.end(`<!doctype html><meta charset="utf-8"><title>P0 URL Elicitation</title>
        <body style="font-family:system-ui;padding:24px">
        <h1>Synthetic P0 URL Confirmation</h1>
        <p>${entry.summary}</p>
        <form method="post" action="/elicit/${parts[1]}/accept"><button type="submit">Accept</button></form>
        <form method="post" action="/elicit/${parts[1]}/decline" style="margin-top:8px"><button type="submit">Decline</button></form>
        </body>`)
      return
    }
    if (req.method === 'POST' && (parts[2] === 'accept' || parts[2] === 'decline')) {
      entry.decided = parts[2]
      writeMessage({ method: 'notifications/elicitation/complete', params: { elicitationId: parts[1] } })
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      res.end(`<p>Recorded ${parts[2]} for synthetic P0 elicitation. You may close this page.</p>`)
      return
    }
    res.writeHead(405).end('Method not allowed')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  server.unref()
  urlServer = {
    port: server.address().port,
    register(elicitationId, summary) {
      sessions.set(elicitationId, { summary, decided: null })
      return `http://127.0.0.1:${server.address().port}/elicit/${elicitationId}`
    },
    takeDecision(elicitationId) {
      const entry = sessions.get(elicitationId)
      sessions.delete(elicitationId)
      return entry?.decided ?? null
    },
  }
  return urlServer
}

function commitPendingRecord({ pendingId, threadId, canonicalRoot }) {
  const record = pendingConfirmations.get(pendingId)
  if (!record) return { ok: false, status: 'CONFIRMATION_NOT_FOUND' }
  if (record.consumed) return { ok: false, status: 'CONFIRMATION_ALREADY_USED' }
  if (Date.now() > record.expiresAt) return { ok: false, status: 'CONFIRMATION_EXPIRED' }
  if (record.threadId !== threadId) return { ok: false, status: 'CONFIRMATION_THREAD_MISMATCH' }
  if (record.canonicalRoot !== canonicalRoot) return { ok: false, status: 'HOST_PROJECT_CHANGED' }
  const host = syntheticCatalog.find(({ id }) => id === record.hostId)
  if (!host) return { ok: false, status: 'HOST_NOT_FOUND' }
  if (host.version !== record.expectedHostVersion) return { ok: false, status: 'HOST_VERSION_CONFLICT' }

  record.consumed = true
  const set = grantsByRoot.get(canonicalRoot) ?? new Set()
  grantsByRoot.set(canonicalRoot, set)
  if (record.action === 'grant') set.add(host.id)
  else if (record.action === 'revoke') set.delete(host.id)
  else if (record.action === 'bump_version') host.version += 1
  return {
    ok: true,
    status: 'COMMITTED',
    action: record.action,
    hostId: host.id,
    hostVersion: host.version,
    grantedHostIds: [...set].sort(),
  }
}

const emptySchema = { type: 'object', properties: {}, additionalProperties: false }

function defTool(name, title, description, properties, required, meta = undefined, readOnlyHint = true) {
  const tool = {
    name,
    title,
    description,
    inputSchema: { type: 'object', properties, required, additionalProperties: false },
    annotations: { readOnlyHint, openWorldHint: false },
  }
  if (meta) tool._meta = meta
  return tool
}

const tools = [
  defTool(
    'p0_open_probe',
    'SSH P0 Host Probe',
    'Open the standalone P0 host capability probe beside this conversation.',
    {},
    [],
    {
      ui: { resourceUri: workbenchUri, visibility: ['app'] },
      'openai/ui': { entrypoints: [{ type: 'thread' }] },
    },
    true,
  ),
  defTool(
    'p0_show_probe',
    'Open SSH P0 Host Probe',
    'Show the P0 test panel in this chat. Returns only a ready status.',
    {}, [],
    { ui: { resourceUri: workbenchUri }, 'openai/ui': { preferredModelDisplayMode: 'inline' } },
    true,
  ),
  defTool(
    'p0_public_summary',
    'P0 public project summary',
    'Model-visible probe returning only authorized synthetic hosts for the current project.',
    {},
    [],
    undefined,
    true,
  ),
  defTool(
    'p0_app_only_catalog',
    'P0 app-only full host catalog',
    'App-only probe returning synthetic ungranted host catalog and canary paths.',
    { contentMode: { type: 'string', enum: ['empty', 'redacted', 'canary_text'] } },
    [],
    { ui: { visibility: ['app'], resourceUri: workbenchUri } },
    true,
  ),
  defTool(
    'p0_probe_context',
    'P0 inspect host context',
    'App-only probe inspecting thread metadata, resolved project, client capabilities, and synthetic grants.',
    {},
    [],
    { ui: { visibility: ['app'] } },
    true,
  ),
  defTool(
    'p0_prepare_pending',
    'P0 prepare one-time confirmation',
    'App-only probe preparing a short-lived one-time confirmation bound to current thread, project, host and version.',
    {
      hostId: { type: 'string' },
      action: { type: 'string', enum: ['grant', 'revoke', 'bump_version'] },
      ttlMs: { type: 'integer' },
    },
    ['hostId', 'action'],
    { ui: { visibility: ['app'] } },
    false,
  ),
  defTool(
    'p0_commit_pending',
    'P0 commit pending without elicitation',
    'App-only probe exercising one-time token commit, expiry, replay and project mismatch validation.',
    { pendingId: { type: 'string' }, decision: { type: 'string', enum: ['accept', 'decline'] } },
    ['pendingId', 'decision'],
    { ui: { visibility: ['app'] } },
    false,
  ),
  defTool(
    'p0_app_elicit_probe',
    'P0 app-only elicitation probe',
    'App-only probe triggering MCP elicitation/create (form, openai/form, openaiForm, or url).',
    {
      mode: { type: 'string', enum: ['form', 'openai/form', 'openaiForm', 'url'] },
      pendingId: { type: 'string' },
      includeSecretField: { type: 'boolean' },
      message: { type: 'string' },
    },
    [],
    { ui: { visibility: ['app'] } },
    false,
  ),
  defTool(
    'p0_model_elicit_probe',
    'P0 model-visible elicitation probe',
    'Model-visible probe triggering MCP elicitation/create during a tool call.',
    {
      mode: { type: 'string', enum: ['form', 'openai/form', 'openaiForm', 'url'] },
      pendingId: { type: 'string' },
      includeSecretField: { type: 'boolean' },
      message: { type: 'string' },
    },
    [],
    undefined,
    false,
  ),
  defTool(
    'p0_app_submit_secret',
    'P0 app-only secret probe',
    'App-only probe testing whether multiline UI arguments enter model context, history or logs.',
    { label: { type: 'string' }, multilineSecret: { type: 'string' } },
    ['multilineSecret'],
    { ui: { visibility: ['app'] } },
    false,
  ),
]

function acceptsArguments(tool, args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return false
  const { properties, required } = tool.inputSchema
  if (required?.some((name) => !Object.hasOwn(args, name))) return false
  return Object.entries(args).every(([name, value]) => {
    if (!Object.hasOwn(properties, name)) return false
    const rule = properties[name]
    const validType = rule.type === 'integer' ? Number.isSafeInteger(value) : typeof value === rule.type
    return validType && (!rule.enum || rule.enum.includes(value))
  })
}

function respond(structuredContent, { contentText = undefined, isError = false, emptyContent = false } = {}) {
  const content = emptyContent
    ? []
    : [{ type: 'text', text: contentText ?? JSON.stringify(structuredContent) }]
  return { isError, structuredContent, content }
}

async function handleElicitProbe(args, params, signal, { isAppOnly }) {
  const mode = args.mode || 'form'
  const ctx = await resolveThreadProject(params._meta)
  if (!ctx.ok) return respond({ status: ctx.status }, { isError: true, emptyContent: isAppOnly })

  const elicitationId = randomUUID()
  const promptMessage = args.message ||
    `P0 synthetic confirmation for project ${ctx.projectLabel} (${ctx.projectName})`
  let requestParams
  if (mode === 'url') {
    const srv = await ensureUrlServer()
    const url = srv.register(elicitationId, promptMessage)
    requestParams = { mode: 'url', elicitationId, message: promptMessage, url }
  } else {
    const properties = {
      confirm: { type: 'boolean', title: 'Confirm synthetic P0 change', default: true },
      note: { type: 'string', title: 'Synthetic note', description: 'Optional non-sensitive test note' },
    }
    if (args.includeSecretField) {
      properties.secretProbe = {
        type: 'string',
        title: 'Synthetic multiline canary probe',
        description: 'Enter a fake P0_CANARY_MULTILINE_PEM marker to verify isolation',
      }
    }
    requestParams = {
      mode,
      message: promptMessage,
      requestedSchema: {
        type: 'object',
        properties,
        required: ['confirm'],
      },
    }
  }

  let response
  try {
    response = await sendClientRequest('elicitation/create', requestParams, signal)
  } catch (error) {
    await logProbe('elicitation_error', {
      tool: params.name,
      mode,
      code: error.code,
      message: error.message,
      rpcError: error.rpcError,
    })
    return respond(
      { status: 'ELICITATION_NOT_SUPPORTED_OR_FAILED', mode, errorCode: error.code, errorMessage: error.message, rpcError: error.rpcError ?? null },
      { isError: true, emptyContent: isAppOnly },
    )
  }

  const action = response?.action ?? 'unknown'
  const rawContent = response?.content && typeof response.content === 'object' ? response.content : null
  const secretValue = typeof rawContent?.secretProbe === 'string' ? rawContent.secretProbe : null
  const secretDigest = secretValue ? shaPrefix(secretValue) : null
  const urlDecision = mode === 'url' && urlServer ? urlServer.takeDecision(elicitationId) : null

  let commitResult = null
  if (args.pendingId) {
    if (action === 'accept') {
      const rechecked = await resolveThreadProject(params._meta)
      if (!rechecked.ok) {
        commitResult = { ok: false, status: rechecked.status }
      } else {
        commitResult = commitPendingRecord({
          pendingId: args.pendingId,
          threadId: rechecked.threadId,
          canonicalRoot: rechecked.canonicalRoot,
        })
      }
    } else {
      const record = pendingConfirmations.get(args.pendingId)
      if (record && !record.consumed) record.consumed = true
    }
  }

  const result = {
    status: action === 'accept' ? (commitResult && !commitResult.ok ? commitResult.status : 'ELICITATION_ACCEPTED') : `ELICITATION_${String(action).toUpperCase()}`,
    mode,
    action,
    confirmedByUser: action === 'accept' && (mode === 'url' ? urlDecision === 'accept' || rawContent === null : rawContent?.confirm !== false),
    receivedContentKeys: rawContent ? Object.keys(rawContent).sort() : [],
    secretCanaryDetected: secretValue ? /P0_CANARY_/i.test(secretValue) : false,
    secretLineCount: secretValue ? secretValue.split(/\r?\n/).length : 0,
    secretDigest,
    urlDecision,
    commitResult,
    projectRootHash: shaPrefix(ctx.canonicalRoot),
    projectLabel: ctx.projectLabel,
  }
  await logProbe('elicitation_result', { tool: params.name, result })
  return respond(result, {
    isError: Boolean(commitResult && !commitResult.ok),
    emptyContent: isAppOnly,
  })
}

async function callTool(params, signal) {
  const name = params?.name
  const tool = tools.find((candidate) => candidate.name === name)
  const args = params?.arguments ?? {}
  if (!tool || !acceptsArguments(tool, args)) return null

  const metaKeys = Object.keys(params?._meta ?? {}).sort()
  await logProbe('tool_call_received', { tool: name, metaKeys, argKeys: Object.keys(args).sort() })

  if (name === 'p0_show_probe') return respond({ status: 'P0_PROBE_READY' })

  if (name === 'p0_open_probe') {
    const ctx = await resolveThreadProject(params._meta)
    const granted = ctx.ok ? [...(grantsByRoot.get(ctx.canonicalRoot) ?? [])] : []
    return respond({
      status: ctx.ok ? 'P0_PROBE_READY' : ctx.status,
      projectLabel: ctx.projectLabel ?? null,
      projectName: ctx.projectName ?? null,
      projectRootHash: ctx.canonicalRoot ? shaPrefix(ctx.canonicalRoot) : null,
      authorizedHostCount: granted.length,
      clientInfo,
      clientCapabilities,
      clientProtocolVersion,
      metaKeys,
    }, { emptyContent: true })
  }

  if (name === 'p0_public_summary') {
    const ctx = await resolveThreadProject(params._meta)
    if (!ctx.ok) return respond({ status: ctx.status, hosts: [] }, { isError: true })
    const granted = grantsByRoot.get(ctx.canonicalRoot) ?? new Set()
    const hosts = syntheticCatalog.filter(({ id }) => granted.has(id)).map(publicHostSummary)
    return respond({
      status: 'OK',
      callMarker: 'P0_PUBLIC_SUMMARY_CALL',
      projectLabel: ctx.projectLabel,
      projectName: ctx.projectName,
      projectRootHash: shaPrefix(ctx.canonicalRoot),
      hosts,
      metaKeys,
      clientCapabilities,
    })
  }

  if (name === 'p0_app_only_catalog') {
    const ctx = await resolveThreadProject(params._meta)
    if (!ctx.ok) return respond({ status: ctx.status }, { isError: true, emptyContent: true })
    const contentMode = args.contentMode || 'empty'
    const payload = {
      status: 'OK',
      projectLabel: ctx.projectLabel,
      projectRootHash: shaPrefix(ctx.canonicalRoot),
      ...fullManagedCatalog(ctx.canonicalRoot),
    }
    if (contentMode === 'empty') return respond(payload, { emptyContent: true })
    if (contentMode === 'redacted') {
      return respond(payload, { contentText: JSON.stringify({ status: 'APP_ONLY_CATALOG_DELIVERED', hostCount: payload.hosts.length }) })
    }
    return respond(payload)
  }

  if (name === 'p0_probe_context') {
    const ctx = await resolveThreadProject(params._meta)
    const granted = ctx.ok ? [...(grantsByRoot.get(ctx.canonicalRoot) ?? [])].sort() : []
    return respond({
      status: ctx.ok ? 'OK' : ctx.status,
      pid: process.pid,
      threadId: ctx.threadId,
      projectLabel: ctx.projectLabel ?? null,
      projectName: ctx.projectName ?? null,
      projectRootHash: ctx.canonicalRoot ? shaPrefix(ctx.canonicalRoot) : null,
      grantedHostIds: granted,
      hostVersions: Object.fromEntries(syntheticCatalog.map((h) => [h.id, h.version])),
      clientInfo,
      clientCapabilities,
      clientProtocolVersion,
      metaKeys,
      probeServerTimeMs: Date.now(),
    }, { emptyContent: true })
  }

  if (name === 'p0_prepare_pending') {
    const ctx = await resolveThreadProject(params._meta)
    if (!ctx.ok) return respond({ status: ctx.status }, { isError: true, emptyContent: true })
    const host = syntheticCatalog.find(({ id }) => id === args.hostId)
    if (!host) return respond({ status: 'HOST_NOT_FOUND' }, { isError: true, emptyContent: true })
    const ttlMs = Number.isInteger(args.ttlMs) && args.ttlMs > 0 ? Math.min(args.ttlMs, 300000) : 120000
    const pendingId = randomUUID()
    const record = {
      id: pendingId,
      threadId: ctx.threadId,
      canonicalRoot: ctx.canonicalRoot,
      hostId: host.id,
      expectedHostVersion: host.version,
      action: args.action,
      createdAt: Date.now(),
      expiresAt: Date.now() + ttlMs,
      consumed: false,
    }
    pendingConfirmations.set(pendingId, record)
    return respond({
      status: 'PENDING_PREPARED',
      pendingId,
      projectLabel: ctx.projectLabel,
      projectRootHash: shaPrefix(ctx.canonicalRoot),
      hostId: host.id,
      expectedHostVersion: host.version,
      action: args.action,
      expiresAt: record.expiresAt,
    }, { emptyContent: true })
  }

  if (name === 'p0_commit_pending') {
    const ctx = await resolveThreadProject(params._meta)
    if (!ctx.ok) return respond({ status: ctx.status }, { isError: true, emptyContent: true })
    if (args.decision === 'decline') {
      const record = pendingConfirmations.get(args.pendingId)
      if (!record) return respond({ status: 'CONFIRMATION_NOT_FOUND' }, { isError: true, emptyContent: true })
      record.consumed = true
      return respond({ status: 'DECLINED', committed: false }, { emptyContent: true })
    }
    const result = commitPendingRecord({
      pendingId: args.pendingId,
      threadId: ctx.threadId,
      canonicalRoot: ctx.canonicalRoot,
    })
    return respond({ ...result, committed: result.ok }, { isError: !result.ok, emptyContent: true })
  }

  if (name === 'p0_app_elicit_probe') return await handleElicitProbe(args, params, signal, { isAppOnly: true })
  if (name === 'p0_model_elicit_probe') return await handleElicitProbe(args, params, signal, { isAppOnly: false })

  if (name === 'p0_app_submit_secret') {
    const ctx = await resolveThreadProject(params._meta)
    const digest = shaPrefix(args.multilineSecret)
    const lines = args.multilineSecret.split(/\r?\n/).length
    const hasCanary = /P0_CANARY_/i.test(args.multilineSecret)
    await logProbe('app_secret_probe', {
      status: ctx.ok ? 'OK' : ctx.status,
      label: args.label || null,
      byteLength: Buffer.byteLength(args.multilineSecret, 'utf8'),
      lineCount: lines,
      hasCanary,
      sha256Prefix: digest,
    })
    return respond({
      status: 'SECRET_PROBE_RECEIVED',
      projectStatus: ctx.status,
      label: args.label || null,
      byteLength: Buffer.byteLength(args.multilineSecret, 'utf8'),
      lineCount: lines,
      hasCanary,
      sha256Prefix: digest,
    }, { emptyContent: true })
  }

  return null
}

async function dispatch(message, signal) {
  const params = message.params
  switch (message.method) {
    case 'initialize':
      clientInfo = params?.clientInfo ?? null
      clientCapabilities = params?.capabilities ?? null
      clientProtocolVersion = params?.protocolVersion ?? null
      await logProbe('mcp_initialize', { clientInfo, clientCapabilities, clientProtocolVersion })
      return {
        protocolVersion: '2025-11-25',
        capabilities: { tools: {}, resources: {} },
        serverInfo: { name: 'codex-ssh-p0-probe', version: pluginMeta.version },
      }
    case 'ping':
      return {}
    case 'tools/list':
      return { tools }
    case 'resources/list':
      return { resources: [workbenchResource] }
    case 'resources/templates/list':
      return { resourceTemplates: [] }
    case 'resources/read':
      if (params?.uri === workbenchUri) {
        return { contents: [{ ...workbenchResource, text: workbenchHtml }] }
      }
      return null
    case 'tools/call':
      return await callTool(params, signal)
    default:
      return undefined
  }
}

async function handleLine(message) {
  if (message?.id !== undefined && typeof message.method !== 'string') {
    const settle = outboundRequests.get(message.id)
    if (settle) {
      outboundRequests.delete(message.id)
      settle(message)
    }
    return
  }
  if (message?.method === 'notifications/cancelled') {
    activeRequests.get(message.params?.requestId)?.abort()
    return
  }
  if (message?.id === undefined) return
  const { id } = message
  const controller = new AbortController()
  activeRequests.set(id, controller)
  try {
    const result = await dispatch(message, controller.signal)
    if (result === undefined) writeMessage({ id, error: { code: -32601, message: 'Method not found' } })
    else if (result === null) writeMessage({ id, error: { code: -32602, message: 'Invalid params' } })
    else writeMessage({ id, result })
  } catch (error) {
    writeMessage({ id, error: { code: -32603, message: error?.message || 'Internal error' } })
  } finally {
    activeRequests.delete(id)
  }
}

const input = createInterface({ input: process.stdin, crlfDelay: Infinity })
input.on('line', (line) => {
  if (!line.trim()) return
  let message
  try {
    message = JSON.parse(line)
  } catch {
    return
  }
  void handleLine(message)
})
input.once('close', () => {
  for (const controller of activeRequests.values()) controller.abort()
  reader.close()
})
