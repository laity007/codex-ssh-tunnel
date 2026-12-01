import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import test from 'node:test'
import { createBrokerOperations } from '../plugins/codex-ssh-tunnel/core/broker-operations.mjs'
import { HostStore } from '../plugins/codex-ssh-tunnel/core/host-store.mjs'
import { openAuthorizedConnection } from '../plugins/codex-ssh-tunnel/core/ssh-connection.mjs'
import { SessionRegistry } from '../plugins/codex-ssh-tunnel/core/session-registry.mjs'

const fixture = process.env.CODEX_SSH_OPENSSH_FIXTURE
const digest = (value) => createHash('sha256').update(value).digest('hex')

test('independent Linux OpenSSH accepts the pinned key and supports PTY and binary SFTP',
  { skip: !fixture, timeout: 20000 }, async (t) => {
    const project = join(fixture, 'project')
    const remote = join(fixture, 'remote', 'OpenSSH 中文.bin')
    const username = process.env.CODEX_SSH_OPENSSH_USER
    const port = Number(process.env.CODEX_SSH_OPENSSH_PORT)
    const store = new HostStore(':memory:')
    const registry = new SessionRegistry({ store })
    t.after(() => { registry.closeAll(); store.close() })
    const hostId = store.saveHost({
      name: 'Independent OpenSSH', host: '127.0.0.1', username, port, identityFile: join(fixture, 'client'),
    })
    store.grant(project, hostId)
    await assert.rejects(() => openAuthorizedConnection({ store, lease: store.connection(project, hostId) }),
      { code: 'HOST_KEY_UNCONFIRMED' })
    const pending = store.pendingFingerprints()[0]
    const key = execFileSync('ssh-keygen', ['-lf', join(fixture, 'host.pub'), '-E', 'sha256'], { encoding: 'utf8' })
    assert.equal(pending.fingerprint, key.split(/\s+/)[1])
    store.confirmFingerprint(pending.id, pending.fingerprint)
    const dispatch = createBrokerOperations({ store, sessions: registry, lookup: () => project })
    const threadId = '00000000-0000-4000-8000-000000000404'
    const signal = AbortSignal.timeout(15000)
    const call = (method, args) => dispatch({ method, threadId, args }, signal)
    const { id: sessionId } = await call('create_session', { hostId })
    const exec = await call('exec', { sessionId, command: "printf 'OPENSSH_EXEC'; exit 23" })
    assert.equal(exec.stdout, 'OPENSSH_EXEC')
    assert.equal(exec.exitCode, 23)
    await call('resize_session', { sessionId, cols: 97, rows: 31 })
    await call('send_input', { sessionId, input: "printf '\\n%s%s\\n' 'CXD_FIX_' 'TURE_PTY'\r" })
    for (;;) {
      const terminal = await call('read_session', { sessionId })
      if (/\r?\nCXD_FIX_TURE_PTY\r?\n/.test(terminal.text)) break
      await delay(50, undefined, { signal })
    }
    const payload = Buffer.concat([Buffer.from('真实 OpenSSH\n'), Buffer.from([0, 255, 8, 129, 1])])
    await writeFile(join(project, 'source.bin'), payload)
    await call('sftp_upload', { sessionId, localPath: 'source.bin', remotePath: remote })
    assert.equal(digest(await readFile(remote)), digest(payload))
    await call('sftp_download', { sessionId, localPath: 'copy.bin', remotePath: remote })
    assert.equal(digest(await readFile(join(project, 'copy.bin'))), digest(payload))
    await call('close_session', { sessionId })
  })
