import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { HostStore } from '../plugins/codex-ssh-tunnel/core/host-store.mjs'
import { openAuthorizedConnection } from '../plugins/codex-ssh-tunnel/core/ssh-connection.mjs'
import { SessionRegistry } from '../plugins/codex-ssh-tunnel/core/session-registry.mjs'
import { TerminalOutput } from '../plugins/codex-ssh-tunnel/core/terminal-output.mjs'
import { newFixtureKey, startLoopbackSsh } from './fixtures/loopback-ssh.mjs'

test('bounded terminal output preserves UTF-8 and advances byte cursors after eviction', () => {
  const output = new TerminalOutput(11)
  const first = Buffer.from('中')
  output.write(first.subarray(0, 2))
  assert.equal(output.read().cursor, 0)
  output.write(first.subarray(2))
  output.write(Buffer.from(' 文😀字'))
  const page = output.read(0, 5)
  assert.deepEqual(page, {
    text: ' 文', cursor: 7, baseCursor: 3, endCursor: 14, dropped: true, hasMore: true,
  })
  assert.deepEqual(output.read(page.cursor), {
    text: '😀字', cursor: 14, baseCursor: 3, endCursor: 14, dropped: false, hasMore: false,
  })
})

test('SSH registry shares one PTY, preserves input and rejects old authorization', { timeout: 20000 }, async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'codex-ssh-terminal-'))
  const privateKey = newFixtureKey()
  const identityFile = join(scratch, 'fixture_key')
  const projectA = join(scratch, 'A')
  const projectB = join(scratch, 'B')
  await writeFile(identityFile, privateKey)
  const fixture = await startLoopbackSsh({ privateKey })
  const store = new HostStore(':memory:')
  const sessions = new SessionRegistry({ store })
  t.after(async () => {
    sessions.closeAll()
    store.close()
    await fixture.close()
    await rm(scratch, { recursive: true, force: true })
  })
  const hostId = store.saveHost({
    name: 'PTY fixture', host: fixture.host, port: fixture.port, username: fixture.username, identityFile,
  })
  store.grant(projectA, hostId)
  await assert.rejects(() => openAuthorizedConnection({ store, lease: store.connection(projectA, hostId) }), {
    code: 'HOST_KEY_UNCONFIRMED',
  })
  const fingerprint = store.pendingFingerprints()[0]
  store.confirmFingerprint(fingerprint.id, fingerprint.fingerprint)
  const [first, reused] = await Promise.all([
    sessions.create(projectA, { hostId }), sessions.create(projectA, { hostId }),
  ])
  const sessionId = first.id
  assert.equal(reused.id, sessionId)
  assert.equal(reused.reused, true)
  assert.equal((await sessions.create(projectA, { hostId, mode: 'existing' })).id, sessionId)
  assert.deepEqual(sessions.list(projectB), [])
  await assert.rejects(() => sessions.read(projectB, { sessionId }), { code: 'SSH_SESSION_NOT_FOUND' })

  await sessions.resize(projectA, { sessionId, cols: 99, rows: 29 })
  const greeting = await until(async () => {
    const read = await sessions.read(projectA, { sessionId })
    return read.text.includes('共享终端') && read
  })
  const input = '  研究数据\r\u0003'
  const expectedEcho = '  研究数据\r\n\u0003'
  assert.equal((await sessions.send(projectA, { sessionId, input })).acceptedBytes, Buffer.byteLength(input))
  const echo = await until(async () => {
    const read = await sessions.read(projectA, { sessionId, cursor: greeting.cursor, generation: greeting.generation })
    return read.text.includes(expectedEcho) && read
  })
  assert.equal(echo.text, expectedEcho)
  const inputEvents = fixture.terminalEvents.filter(({ event }) => event === 'input')
  assert.deepEqual(Buffer.concat(inputEvents.map(({ input: bytes }) => bytes)), Buffer.from(input))
  assert.equal((await sessions.read(projectA, { sessionId, cursor: echo.cursor })).text, '')
  assert.equal(fixture.terminalEvents.filter(({ event }) => event === 'pty').length, 1)
  const resize = fixture.terminalEvents.find(({ event }) => event === 'resize')
  assert.equal(resize.dimensions.cols, 99)
  assert.equal(resize.dimensions.rows, 29)

  const nonzero = await sessions.exec(projectA, { sessionId, command: 'fixture-fail' })
  assert.deepEqual(nonzero, { status: 'exited', exitCode: 23, signal: null, success: false,
    truncated: false, stdout: fixture.marker + '\n', stderr: 'fixture diagnostic\n' })
  const signalled = await sessions.exec(projectA, { sessionId, command: 'fixture-signal' })
  assert.equal(signalled.signal, 'SIGTERM')
  assert.equal(signalled.success, false)
  const timed = await sessions.exec(projectA, { sessionId, command: 'fixture-wait', timeoutMs: 50 })
  assert.equal(timed.status, 'timed_out')
  assert.equal(timed.success, false)
  const ok = await sessions.exec(projectA, { sessionId, command: 'fixture-marker' })
  assert.equal(ok.success, true)
  assert.equal(ok.exitCode, 0)
  const large = await sessions.exec(projectA, { sessionId, command: 'fixture-large' })
  assert.equal(large.success, true)
  assert.equal(large.truncated, true)
  assert.equal(Buffer.byteLength(large.stdout), 256 * 1024)

  fixture.disconnect()
  await until(() => sessions.list(projectA).find((record) => record.state === 'reconnecting'))
  await until(() => sessions.list(projectA).find((record) => record.generation === 2))
  const reconnected = await sessions.read(projectA, { sessionId, cursor: echo.cursor, generation: echo.generation })
  assert.equal(reconnected.generation, 2)
  assert.equal(reconnected.reset, true)
  const idle = await sessions.create(projectA, { hostId, mode: 'new' })
  const now = Date.now()
  sessions.revalidate(now + 15 * 60 * 1000 + 1)
  assert.equal(sessions.list(projectA).some(({ id }) => id === idle.id), false)
  const replacement = await sessions.create(projectA, { hostId })
  store.revoke(projectA, hostId)
  sessions.revalidate()
  assert.deepEqual(sessions.list(projectA), [])
  await assert.rejects(() => sessions.send(projectA, { sessionId: replacement.id, input: 'stale' }), {
    code: 'SSH_SESSION_NOT_FOUND',
  })
})

async function until(check) {
  const deadline = Date.now() + 4000
  while (Date.now() < deadline) {
    const result = await check()
    if (result) return result
    await delay(15)
  }
  assert.fail('The expected SSH fixture event did not arrive')
}
