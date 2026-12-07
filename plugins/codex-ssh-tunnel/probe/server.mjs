import { readFile } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import { BrokerClient } from '../core/broker-client.mjs'
import { hostDraftCwd, hostThreadId, sandboxStateCapability, supportsDraftProject } from '../core/codex-context.mjs'
import { acceptsArguments, sessionTools } from '../core/session-tools.mjs'
import { filesAppTools, sftpTools } from '../core/sftp-tools.mjs'
import { workbenchAppTools } from '../core/workbench-tools.mjs'
import { demoSessionId, projectContext } from './context.mjs'

const resourceUri = 'ui://codex-ssh-tunnel/m0-workbench'
const terminalUri = 'ui://codex-ssh-tunnel/workbench'
const mimeType = 'text/html;profile=mcp-app'
const resource = { uri: resourceUri, name: 'SSH Workbench Probe', mimeType }
const terminalResource = {
  uri: terminalUri,
  name: 'SSH Workbench',
  mimeType,
  _meta: {
    ui: { prefersBorder: true },
    'openai/ui': {
      availableDisplayModes: ['inline', 'fullscreen'],
      preferredDisplayMode: 'fullscreen',
    },
  },
}
const html = await readFile(new URL('./workbench.html', import.meta.url), 'utf8')
const { version: pluginVersion } = JSON.parse(await readFile(new URL('../.codex-plugin/plugin.json', import.meta.url), 'utf8'))
const broker = new BrokerClient()
const activeRequests = new Map()
const probeEnabled = process.env.CODEX_SSH_TUNNEL_ENABLE_PROBE === '1'
const probeTools = new Set(['list_demo_hosts', 'read_demo_session', 'open_ssh_workbench_probe'])
const emptyInput = { type: 'object', properties: {}, additionalProperties: false }
const tools = [
  {
    name: 'open_ssh_workbench',
    title: 'SSH Workbench',
    description: 'Open the project SSH workbench and shared terminal beside this conversation.',
    inputSchema: emptyInput,
    _meta: {
      ui: { resourceUri: terminalUri, visibility: ['app'] },
      'openai/ui': { entrypoints: [{ type: 'thread' }] },
    },
  },
  {
    name: 'list_hosts',
    title: 'List project SSH hosts',
    description: 'List saved SSH hosts that the operator explicitly granted to the current Codex project.',
    inputSchema: emptyInput,
  },
  {
    name: 'list_demo_hosts',
    title: 'List SSH fixture hosts',
    description: 'Check which synthetic SSH hosts the current Codex project can see.',
    inputSchema: emptyInput,
  },
  {
    name: 'read_demo_session',
    title: 'Check the SSH fixture session',
    description: 'Read the marker of a synthetic session when the current project owns it.',
    inputSchema: {
      type: 'object', required: ['sessionId'], additionalProperties: false,
      properties: { sessionId: { type: 'string' } },
    },
  },
  {
    name: 'open_ssh_workbench_probe',
    title: 'SSH Workbench Probe',
    description: 'Open the read-only SSH Workbench probe beside the current chat.',
    inputSchema: emptyInput,
    _meta: {
      ui: { resourceUri },
      'openai/ui': { entrypoints: [{ type: 'thread' }] },
    },
  },
].filter(({ name }) => probeEnabled || !probeTools.has(name))
  .map((tool) => ({ ...tool, annotations: { readOnlyHint: true, openWorldHint: false } }))
  .concat(sessionTools, sftpTools, filesAppTools, workbenchAppTools)
const remote = new Set([...sessionTools, ...sftpTools, ...filesAppTools, ...workbenchAppTools].map(({ name }) => name))
const appOnlySilent = new Set(workbenchAppTools.map(({ name }) => name))

let clientAdvertisesRoots = false
let draftProjectSupported = false
let terminalHtml

async function callTool(params, signal) {
  const name = params?.name
  const tool = tools.find((candidate) => candidate.name === name)
  const args = params?.arguments ?? {}
  if (!tool || !acceptsArguments(tool, args)) return null

  let result
  if (name === 'open_ssh_workbench') {
    result = { status: 'WORKBENCH_READY' }
  } else if (remote.has(name)) {
    const threadId = hostThreadId(params._meta)
    if (!threadId) return toolError('HOST_THREAD_MISSING', undefined, undefined, appOnlySilent.has(name))
    try {
      const draftCwd = hostDraftCwd(params._meta, draftProjectSupported)
      result = await broker.call({ method: name, threadId, args, draftCwd }, signal)
    } catch (error) {
      return toolError(signal.aborted ? 'SSH_OPERATION_CANCELLED' : error.code, error.transfer,
        probeEnabled ? error.diagnostic : undefined, appOnlySilent.has(name))
    }
  } else if (name === 'list_hosts') {
    const { listProjectHosts } = await import('../core/host-tools.mjs')
    result = await listProjectHosts(params._meta, { draftCwd: hostDraftCwd(params._meta, draftProjectSupported) })
  } else {
    const context = await projectContext(params._meta)
    const allowed = context.status === 'AUTHORIZED'
    result = {
      ...context,
      source: 'thread/read',
      metadataKeys: Object.keys(params._meta ?? {}).sort(),
      clientAdvertisesRoots,
    }
    if (name === 'read_demo_session') {
      if (allowed && args.sessionId === demoSessionId) result.marker = 'M0_PROJECT_A_SESSION'
      else if (allowed) result.status = 'SESSION_NOT_FOUND'
    } else {
      result.hosts = allowed ? [{ id: 'demo', name: 'Local SSH fixture', host: 'demo.invalid' }] : []
    }
  }
  const content = appOnlySilent.has(name) ? [] : [{ type: 'text', text: JSON.stringify(result) }]
  return { structuredContent: result, content }
}

function toolError(code, transfer, diagnostic, silent = false) {
  const status = /^[A-Z][A-Z0-9_]{3,60}$/.test(code ?? '') ? code : 'SSH_OPERATION_FAILED'
  const result = transfer ? { status, ...transfer } : { status }
  if (diagnostic) result.diagnostic = diagnostic
  return { isError: true, structuredContent: result, content: silent ? [] : [{ type: 'text', text: JSON.stringify(result) }] }
}

async function dispatch(message, signal) {
  const params = message.params
  switch (message.method) {
    case 'initialize':
      clientAdvertisesRoots = Object.hasOwn(params?.capabilities ?? {}, 'roots')
      draftProjectSupported = supportsDraftProject(params?.clientInfo)
      return { protocolVersion: '2025-11-25',
        capabilities: { tools: {}, resources: {}, experimental: { [sandboxStateCapability]: {} } },
        serverInfo: { name: 'codex-ssh-tunnel', version: pluginVersion } }
    case 'ping':
      return {}
    case 'tools/list':
      return { tools }
    case 'resources/list':
      return { resources: probeEnabled ? [terminalResource, resource] : [terminalResource] }
    case 'resources/templates/list':
      return { resourceTemplates: [] }
    case 'resources/read':
      if (probeEnabled && params?.uri === resourceUri) return { contents: [{ ...resource, text: html }] }
      if (params?.uri === terminalUri) {
        const { renderWorkbench } = await import('../workbench/resource.mjs')
        terminalHtml ??= await renderWorkbench()
        return { contents: [{ ...terminalResource, text: terminalHtml }] }
      }
      return null
    case 'tools/call':
      return await callTool(params, signal)
    default:
      return undefined
  }
}

function write(message) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n')
}

async function handle(message) {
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
    if (result === undefined) write({ id, error: { code: -32601, message: 'Method not found' } })
    else if (result === null) write({ id, error: { code: -32602, message: 'Invalid probe request' } })
    else write({ id, result })
  } catch {
    write({ id, error: { code: -32603, message: 'Probe failed' } })
  } finally {
    activeRequests.delete(id)
  }
}

for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  try {
    void handle(JSON.parse(line))
  } catch {
    write({ id: null, error: { code: -32700, message: 'Invalid JSON' } })
  }
}
for (const controller of activeRequests.values()) controller.abort()
