import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

test('workbench renders the entrypoint result and refreshes access through the host bridge', async () => {
  const page = await readFile(new URL('../plugins/codex-ssh-tunnel/probe/workbench.html', import.meta.url), 'utf8')
  const script = page.match(/<script>([\s\S]*?)<\/script>/)[1]
  const elements = {
    entry: { textContent: 'Waiting for the chat tab to load…' },
    check: { disabled: true, addEventListener: (_, listener) => { click = listener } },
    status: { textContent: '' },
  }
  const messages = []
  let receive
  let click
  const parent = { postMessage: (message) => messages.push(JSON.parse(JSON.stringify(message))) }
  const sendFromParent = (message) => receive({ source: parent, data: { jsonrpc: '2.0', ...message } })
  runInNewContext(script, {
    window: { parent, addEventListener: (_, listener) => { receive = listener } },
    document: { getElementById: (id) => elements[id] },
    setTimeout, clearTimeout,
  })

  assert.equal(messages[0].method, 'ui/initialize')
  assert.equal(elements.check.disabled, true)
  const allowed = { project: 'A', status: 'AUTHORIZED', hosts: [{ id: 'demo' }] }
  const denied = { project: 'B', status: 'PROJECT_NOT_AUTHORIZED', hosts: [] }
  receive({
    source: {}, data: { jsonrpc: '2.0', method: 'ui/notifications/tool-result',
      params: { structuredContent: denied } },
  })
  assert.match(elements.entry.textContent, /^Waiting/)
  sendFromParent({ method: 'ui/notifications/tool-result', params: { structuredContent: allowed } })
  sendFromParent({ id: messages[0].id, result: {} })
  await Promise.resolve()
  assert.equal(messages[1].method, 'ui/notifications/initialized')
  assert.equal(elements.check.disabled, false)
  assert.equal(elements.entry.textContent, 'Project A · AUTHORIZED · 1 fixture hosts')

  const clicked = click()
  assert.equal(elements.check.disabled, true)
  assert.equal(messages[2].method, 'tools/call')
  assert.deepEqual(messages[2].params, { name: 'list_demo_hosts', arguments: {} })
  sendFromParent({ id: messages[2].id, result: { structuredContent: denied } })
  await clicked
  assert.equal(elements.check.disabled, false)
  assert.equal(elements.status.textContent, 'Project B · PROJECT_NOT_AUTHORIZED · 0 fixture hosts')
})
