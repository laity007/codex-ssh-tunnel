import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'

const scriptDir = dirname(fileURLToPath(import.meta.url))
const htmlPath = join(dirname(scriptDir), 'plugins', 'codex-ssh-p0-probe', 'workbench.html')
const html = await readFile(htmlPath, 'utf8')
const script = html.match(/<script>([\s\S]*?)<\/script>/)?.[1]
assert.ok(script, 'Expected inline script in P0 workbench.html')

function makeElement(id) {
  const listeners = new Map()
  return {
    id,
    disabled: true,
    checked: false,
    value: id === 'elicit-action' ? 'grant' : id === 'secret-input' ? 'P0_CANARY_MULTILINE_PEM_LINE1\nP0_CANARY_MULTILINE_PEM_LINE2' : '',
    textContent: '',
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, [])
      listeners.get(type).push(fn)
    },
    async trigger(type, event = {}) {
      const list = listeners.get(type) ?? []
      for (const fn of list) await fn(event)
    },
  }
}

const elements = new Map()
for (const id of [
  'project-banner', 'btn-refresh', 'poll-toggle', 'btn-fullscreen', 'btn-inline',
  'handshake-out', 'btn-public', 'btn-app-empty', 'btn-app-text', 'catalog-out',
  'elicit-action', 'btn-elicit-form', 'btn-elicit-openai', 'btn-elicit-url',
  'btn-replay', 'elicit-out', 'secret-input', 'btn-secret-app', 'btn-secret-elicit',
  'secret-out', 'btn-export', 'btn-clear-log', 'event-log',
]) {
  elements.set(id, makeElement(id))
}

const docListeners = new Map()
const winListeners = new Map()
const outbound = []
let docVisibility = 'visible'
const intervals = []
let intervalId = 0

const parent = {
  postMessage(message) {
    outbound.push(JSON.parse(JSON.stringify(message)))
  },
}

const documentObj = {
  get visibilityState() { return docVisibility },
  getElementById: (id) => elements.get(id),
  addEventListener(type, fn) {
    if (!docListeners.has(type)) docListeners.set(type, [])
    docListeners.get(type).push(fn)
  },
}

const windowObj = {
  parent,
  addEventListener(type, fn) {
    if (!winListeners.has(type)) winListeners.set(type, [])
    winListeners.get(type).push(fn)
  },
}

const sandbox = {
  window: windowObj,
  document: documentObj,
  performance: { now: () => 10 },
  setTimeout,
  clearTimeout,
  setInterval(fn, ms) {
    const entry = { id: ++intervalId, fn, ms, cleared: false }
    intervals.push(entry)
    return entry.id
  },
  clearInterval(id) {
    const entry = intervals.find((i) => i.id === id)
    if (entry) entry.cleared = true
  },
}

const dispatchFromParent = async (msg) => {
  for (const fn of winListeners.get('message') ?? []) {
    await fn({ source: parent, data: { jsonrpc: '2.0', ...msg } })
  }
  await new Promise((r) => setImmediate(r))
}

runInNewContext(script, sandbox)

// 1. Handshake
assert.equal(outbound[0]?.method, 'ui/initialize')
await dispatchFromParent({
  id: outbound[0].id,
  result: {
    protocolVersion: '2026-01-26',
    hostCapabilities: { message: { text: true } },
    hostContext: { locale: 'zh-CN', theme: 'dark', availableDisplayModes: ['inline', 'fullscreen'] },
  },
})

assert.equal(outbound[1]?.method, 'ui/notifications/initialized')
assert.equal(outbound[2]?.method, 'tools/call')
assert.equal(outbound[2]?.params?.name, 'p0_probe_context')
assert.equal(elements.get('btn-refresh').disabled, false)

// Reply to initial context check (Project A)
await dispatchFromParent({
  id: outbound[2].id,
  result: {
    structuredContent: {
      status: 'OK',
      projectLabel: 'A',
      projectName: 'P0-Project-A',
      projectRootHash: 'hashA',
      grantedHostIds: ['p0-host-alpha', 'p0-host-beta'],
    },
  },
})
assert.match(elements.get('project-banner').textContent, /Project: A .* Hash: hashA/)

// 2. Host context changed notification triggers refresh & detects project change
await dispatchFromParent({
  method: 'ui/notifications/host-context-changed',
  params: { cwd: 'B' },
})
const ctxAfterNotify = outbound.at(-1)
assert.equal(ctxAfterNotify.params.name, 'p0_probe_context')
await dispatchFromParent({
  id: ctxAfterNotify.id,
  result: {
    structuredContent: {
      status: 'OK',
      projectLabel: 'B',
      projectName: 'P0-Project-B',
      projectRootHash: 'hashB',
      grantedHostIds: ['p0-host-beta'],
    },
  },
})
assert.match(elements.get('project-banner').textContent, /Project: B .* Hash: hashB/)
assert.match(elements.get('event-log').textContent, /project_switched_detected/)

// 3. Visibilitychange triggers refresh
docVisibility = 'visible'
for (const fn of docListeners.get('visibilitychange') ?? []) await fn()
const ctxAfterVis = outbound.at(-1)
assert.equal(ctxAfterVis.params.name, 'p0_probe_context')
await dispatchFromParent({
  id: ctxAfterVis.id,
  result: { structuredContent: { status: 'OK', projectLabel: 'B', projectName: 'P0-Project-B', projectRootHash: 'hashB', grantedHostIds: ['p0-host-beta'] } },
})

// 4. Display mode request
const modePromise = elements.get('btn-fullscreen').trigger('click')
const modeReq = outbound.at(-1)
assert.equal(modeReq.method, 'ui/request-display-mode')
assert.deepEqual(modeReq.params, { mode: 'fullscreen' })
await dispatchFromParent({ id: modeReq.id, result: { mode: 'fullscreen' } })
await modePromise
assert.match(elements.get('handshake-out').textContent, /"mode": "fullscreen"/)

// 5. Elicit flow + replay
const elicitPromise = elements.get('btn-elicit-form').trigger('click')
const prepReq = outbound.at(-1)
assert.equal(prepReq.params.name, 'p0_prepare_pending')
await dispatchFromParent({ id: prepReq.id, result: { structuredContent: { status: 'PENDING_PREPARED', pendingId: 'pend-1' } } })
const elicitReq = outbound.at(-1)
assert.equal(elicitReq.params.name, 'p0_app_elicit_probe')
assert.equal(elicitReq.params.arguments.pendingId, 'pend-1')
await dispatchFromParent({ id: elicitReq.id, result: { structuredContent: { status: 'ELICITATION_ACCEPTED', action: 'accept' } } })
const postElicitCtx = outbound.at(-1)
assert.equal(postElicitCtx.params.name, 'p0_probe_context')
await dispatchFromParent({ id: postElicitCtx.id, result: { structuredContent: { status: 'OK', projectLabel: 'B', projectRootHash: 'hashB', grantedHostIds: ['p0-host-beta', 'p0-host-gamma'] } } })
await elicitPromise
assert.equal(elements.get('btn-replay').disabled, false)

// 6. App secret submit & poll toggle & export
const secPromise = elements.get('btn-secret-app').trigger('click')
const secReq = outbound.at(-1)
assert.equal(secReq.params.name, 'p0_app_submit_secret')
await dispatchFromParent({ id: secReq.id, result: { structuredContent: { status: 'SECRET_PROBE_RECEIVED', sha256Prefix: 'abc123' } } })
await secPromise
assert.match(elements.get('secret-out').textContent, /SECRET_PROBE_RECEIVED/)

elements.get('poll-toggle').checked = true
await elements.get('poll-toggle').trigger('change', { target: elements.get('poll-toggle') })
assert.equal(intervals.length, 1)
assert.equal(intervals[0].ms, 2000)
elements.get('poll-toggle').checked = false
await elements.get('poll-toggle').trigger('change', { target: elements.get('poll-toggle') })
assert.equal(intervals[0].cleared, true)

await elements.get('btn-export').trigger('click')
const exported = JSON.parse(elements.get('event-log').textContent)
assert.ok(Array.isArray(exported.events) && exported.events.length > 0)
assert.equal(exported.lastProjectHash, 'hashB')

console.log(JSON.stringify({ uiBridgeVerified: true, exportedEvents: exported.events.length }))
