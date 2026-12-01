import assert from 'node:assert/strict'
import test from 'node:test'
import { WindowsSecrets } from '../plugins/codex-ssh-tunnel/core/windows-secrets.mjs'

test('Windows DPAPI protects Unicode credentials for the current user', {
  skip: process.platform !== 'win32', timeout: 20000,
}, async () => {
  const fixture = 'fixture 密钥\n含空格 123'
  const protectedBytes = await new WindowsSecrets().seal(fixture)
  assert.ok(protectedBytes.length > Buffer.byteLength(fixture))
  assert.equal(protectedBytes.includes(Buffer.from(fixture)), false)
  assert.equal(await new WindowsSecrets().open(protectedBytes), fixture)
  const damaged = Buffer.from(protectedBytes)
  damaged[damaged.length - 1] ^= 1
  await assert.rejects(() => new WindowsSecrets().open(damaged), {
    code: 'SECRET_UNAVAILABLE',
  })
})
