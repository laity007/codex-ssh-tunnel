import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { projectContext } from '../plugins/codex-ssh-tunnel/probe/context.mjs'

test('project identity comes from the host lookup and matches an exact existing root', async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'codex-ssh-context-'))
  t.after(() => rm(scratch, { recursive: true, force: true }))
  const a = join(scratch, 'A')
  const b = join(scratch, 'B')
  const nested = join(a, 'nested')
  await Promise.all([mkdir(nested, { recursive: true }), mkdir(b)])
  const configPath = join(scratch, 'fixtures.json')
  const install = (a, b) =>
    writeFile(configPath, JSON.stringify({ version: 1, projectA: a, projectB: b }))
  await install(a, b)

  const threadId = '11111111-2222-4333-8444-555555555555'
  const lookup = (cwd) => ({ configPath, readCwd: async (id) => {
    assert.equal(id, threadId)
    return cwd
  } })

  assert.deepEqual(await projectContext({ threadId, cwd: b }, lookup(a)), {
    status: 'AUTHORIZED', project: 'A',
  })
  assert.deepEqual(await projectContext({ threadId, cwd: a }, lookup(b)), {
    status: 'PROJECT_NOT_AUTHORIZED', project: 'B',
  })
  assert.deepEqual(await projectContext({ threadId }, lookup(nested)), {
    status: 'PROJECT_NOT_AUTHORIZED',
  })
  assert.deepEqual(await projectContext({ cwd: a }, lookup(a)), { status: 'HOST_THREAD_MISSING' })
  assert.deepEqual(await projectContext({ threadId }, lookup(join(a, 'missing'))), {
    status: 'HOST_PROJECT_UNAVAILABLE',
  })
  await install(a, a)
  assert.deepEqual(await projectContext({ threadId }, lookup(a)), { status: 'FIXTURES_NOT_CONFIGURED' })
})
