import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { callBroker, startBrokerTransport } from '../plugins/codex-ssh-tunnel/core/broker-ipc.mjs'

test('local broker authenticates both endpoints before handling a request and propagates cancellation',
  { timeout: 10000 }, async (t) => {
    const scratch = await mkdtemp(join(tmpdir(), 'codex-ssh-broker-'))
    const path = process.platform === 'win32'
      ? '\\\\.\\pipe\\codex-ssh-broker-test-' + randomUUID()
      : join(scratch, 'broker.sock')
    const key = randomBytes(32)
    const observed = []
    let markWaiting
    let markCancelled
    const waiting = new Promise((resolve) => { markWaiting = resolve })
    const cancelled = new Promise((resolve) => { markCancelled = resolve })
    const broker = await startBrokerTransport(path, key, async (request, signal) => {
      observed.push(request)
      if (request.method === 'wait') {
        markWaiting()
        await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }))
        markCancelled(signal.reason.code)
      }
      return { outcome: 'fixture ✓' }
    })
    t.after(async () => {
      await broker.close()
      await rm(scratch, { recursive: true, force: true })
    })
    await assert.rejects(() => callBroker(path, randomBytes(32), { method: 'unauthorized' }),
      { code: 'BROKER_AUTH_FAILED' })
    assert.deepEqual(observed, [])
    assert.deepEqual(await callBroker(path, key, { method: 'fixture' }), { outcome: 'fixture ✓' })
    assert.deepEqual(observed, [{ method: 'fixture' }])
    const controller = new AbortController()
    const operation = callBroker(path, key, { method: 'wait' }, controller.signal)
    await waiting
    controller.abort()
    await assert.rejects(operation, { name: 'AbortError' })
    assert.equal(await cancelled, 'BROKER_CLIENT_DISCONNECTED')
  })
