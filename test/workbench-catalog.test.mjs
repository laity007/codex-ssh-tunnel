import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

test('ordinary installs advertise only the functional SSH workbench', async () => {
  const target = fileURLToPath(new URL('../plugins/codex-ssh-tunnel/probe/server.mjs', import.meta.url))
  const env = { ...process.env }
  delete env.CODEX_SSH_TUNNEL_ENABLE_PROBE
  const result = await new Promise((resolve, reject) => {
    const child = execFile(process.execPath, [target], { env, windowsHide: true }, (error, stdout) => {
      if (error) reject(error)
      else resolve(stdout)
    })
    const calls = ['tools/list', 'resources/list'].map((method, id) => ({ jsonrpc: '2.0', id, method }))
    child.stdin.end(calls.map((request) => JSON.stringify(request)).join('\n') + '\n')
  })
  const results = result.trim().split('\n').map((line) => JSON.parse(line))
  const tools = results.find(({ id }) => id === 0).result.tools
  assert.deepEqual(tools.filter((tool) => tool._meta?.['openai/ui']?.entrypoints)
    .map(({ name, title }) => ({ name, title })), [{ name: 'open_ssh_workbench', title: 'SSH Workbench' }])
  assert.equal(tools.some(({ name }) => name.includes('demo')), false)
  assert.equal(tools.filter((item) => !item._meta?.ui?.visibility ||
    item._meta.ui.visibility.includes('model')).length, 17)
  assert.deepEqual(results.find(({ id }) => id === 1).result.resources.map(({ name }) => name), ['SSH Workbench'])
})
