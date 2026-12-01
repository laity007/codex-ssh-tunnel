import { readFile } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import { demoSessionId, projectContext } from './context.mjs'

const resourceUri = 'ui://codex-ssh-tunnel/m0-workbench'
const mimeType = 'text/html;profile=mcp-app'
const resource = { uri: resourceUri, name: 'SSH Workbench Probe', mimeType }
const html = await readFile(new URL('./workbench.html', import.meta.url), 'utf8')
const emptyInput = { type: 'object', properties: {}, additionalProperties: false }
const tools = [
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
].map((tool) => ({ ...tool, annotations: { readOnlyHint: true, openWorldHint: false } }))

let clientAdvertisesRoots = false

async function callTool(params) {
  const name = params?.name
  const tool = tools.find((candidate) => candidate.name === name)
  const args = params?.arguments ?? {}
  if (!tool || !args || typeof args !== 'object' || Array.isArray(args)) return null
  const keys = Object.keys(args)
  if (name === 'read_demo_session') {
    if (keys.length !== 1 || typeof args.sessionId !== 'string') return null
  } else if (keys.length) {
    return null
  }

  let result
  if (name === 'list_hosts') {
    const { listProjectHosts } = await import('../core/host-tools.mjs')
    result = await listProjectHosts(params._meta)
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
  return { structuredContent: result, content: [{ type: 'text', text: JSON.stringify(result) }] }
}

async function dispatch(message) {
  const params = message.params
  switch (message.method) {
    case 'initialize':
      clientAdvertisesRoots = Object.hasOwn(params?.capabilities ?? {}, 'roots')
      return { protocolVersion: '2025-11-25', capabilities: { tools: {}, resources: {} },
        serverInfo: { name: 'codex-ssh-tunnel', version: '0.2.0' } }
    case 'ping':
      return {}
    case 'tools/list':
      return { tools }
    case 'resources/list':
      return { resources: [resource] }
    case 'resources/templates/list':
      return { resourceTemplates: [] }
    case 'resources/read':
      return params?.uri === resourceUri ? { contents: [{ ...resource, text: html }] } : null
    case 'tools/call':
      return await callTool(params)
    default:
      return undefined
  }
}

function write(message) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n')
}

async function handle(message) {
  if (message?.id === undefined) return
  const { id } = message
  try {
    const result = await dispatch(message)
    if (result === undefined) write({ id, error: { code: -32601, message: 'Method not found' } })
    else if (result === null) write({ id, error: { code: -32602, message: 'Invalid probe request' } })
    else write({ id, result })
  } catch {
    write({ id, error: { code: -32603, message: 'Probe failed' } })
  }
}

for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  try {
    void handle(JSON.parse(line))
  } catch {
    write({ id: null, error: { code: -32700, message: 'Invalid JSON' } })
  }
}
