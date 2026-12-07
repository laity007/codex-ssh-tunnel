import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { HostContextError, hostDraftCwd, resolveHostProject, supportsDraftProject } from '../plugins/codex-ssh-tunnel/core/codex-context.mjs'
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

test('draft cwd requires supported Codex transport, a thread id, and matching local host metadata', () => {
  const threadId = '11111111-2222-4333-8444-555555555555'
  const cwd = join(tmpdir(), '示例 项目#1')
  const sandboxCwd = pathToFileURL(cwd).href
  const client = (version) => ({ name: 'codex-mcp-client', version })
  const metadata = {
    threadId,
    'codex/sandbox-state': { sandboxCwd },
    'codex/sandbox-state-meta': { sandboxCwd },
    'codex/sandbox-launcher': { codexExecutable: process.execPath },
  }
  assert.equal(supportsDraftProject(client('0.171.0-alpha.13.1')), false)
  assert.equal(supportsDraftProject(client('0.171.0-alpha.13.2')), true)
  assert.equal(supportsDraftProject(client('0.174.0-alpha.17')), true)
  assert.equal(supportsDraftProject({ name: 'other', version: '0.174.0-alpha.17' }), false)
  assert.equal(hostDraftCwd(metadata, true), cwd)
  assert.equal(hostDraftCwd(metadata, false), undefined)
  assert.equal(hostDraftCwd({ ...metadata, threadId: undefined }, true), undefined)
  assert.equal(hostDraftCwd({ ...metadata, 'codex/sandbox-launcher': undefined }, true), undefined)
  assert.equal(hostDraftCwd({ ...metadata, 'codex/sandbox-state-meta': { sandboxCwd: 'file:///other' } }, true), undefined)
  assert.equal(hostDraftCwd({ threadId, cwd }, true), undefined)
})

test('draft project is available only while the independent host reader reports an unsaved chat', async (t) => {
  const scratch = await realpath(await mkdtemp(join(tmpdir(), 'codex-ssh-draft-context-')))
  t.after(() => rm(scratch, { recursive: true, force: true }))
  const threadId = '11111111-2222-4333-8444-555555555555'
  const draftCwd = join(scratch, 'A')
  const persistedCwd = join(scratch, 'B')
  await Promise.all([mkdir(draftCwd), mkdir(persistedCwd)])
  const unavailable = (code) => async () => { throw new HostContextError(code) }
  const unsaved = unavailable('HOST_CHAT_NOT_SAVED')

  assert.deepEqual(await resolveHostProject(threadId, undefined, { lookup: unsaved, draftCwd }), {
    root: draftCwd, isDraft: true,
  })
  assert.deepEqual(await resolveHostProject(threadId, undefined, { lookup: async () => persistedCwd, draftCwd }), {
    root: persistedCwd, isDraft: false,
  })
  await assert.rejects(resolveHostProject(threadId, undefined, { lookup: unsaved }), { code: 'HOST_CHAT_NOT_SAVED' })
  await assert.rejects(resolveHostProject(threadId, undefined, {
    lookup: unavailable('HOST_PROJECT_UNAVAILABLE'), draftCwd,
  }), { code: 'HOST_PROJECT_UNAVAILABLE' })
  await assert.rejects(resolveHostProject(threadId, undefined, {
    lookup: unsaved, draftCwd: join(scratch, 'missing'),
  }), { code: 'ENOENT' })
})
