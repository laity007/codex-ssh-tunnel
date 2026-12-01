import { mkdtemp, rm, rmdir, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { HostStore } from '../plugins/codex-ssh-tunnel/core/host-store.mjs'
import { canonicalDirectory, stateDatabase } from '../plugins/codex-ssh-tunnel/core/local-storage.mjs'
import { openAuthorizedConnection } from '../plugins/codex-ssh-tunnel/core/ssh-connection.mjs'
import { newFixtureKey, startLoopbackSsh } from '../test/fixtures/loopback-ssh.mjs'
import { createSftpFixture } from '../test/fixtures/sftp-fixture.mjs'

const [, , root, codexExecutable, mode] = process.argv
if (!root || !codexExecutable) {
  throw new Error('Usage: node scripts/run-desktop-terminal-fixture.mjs <project-directory> <codex-executable> [--sftp]')
}
const projectRoot = await canonicalDirectory(root)
const scratch = await mkdtemp(join(tmpdir(), 'codex-ssh-preview-host-'))
const identityFile = join(scratch, 'temporary-fixture-key.pem')
const privateKey = newFixtureKey()
await writeFile(identityFile, privateKey)
const sftp = mode === '--sftp' ? createSftpFixture({ readDelay: 5 }) : undefined
const fixture = await startLoopbackSsh({ privateKey, sftp })
const store = new HostStore(await stateDatabase())
let hostId
let demoFolder
let demoFile

try {
  if (!store.getCodexExecutable()) store.setCodexExecutable(codexExecutable)
  const name = sftp ? 'V1 terminal and SFTP fixture' : 'M2 shared terminal fixture'
  hostId = store.saveHost({
    name, host: fixture.host, port: fixture.port, username: fixture.username, identityFile,
  })
  store.grant(projectRoot, hostId)
  try {
    const client = await openAuthorizedConnection({ store, lease: store.connection(projectRoot, hostId) })
    client.destroy()
    throw new Error('A new fixture must require fingerprint confirmation')
  } catch (error) {
    if (error.code !== 'HOST_KEY_UNCONFIRMED') throw error
  }
  const challenge = store.pendingFingerprints().find(({ projectRoot: candidate, port }) =>
    candidate === projectRoot && port === fixture.port)
  if (!challenge) throw new Error('The fixture fingerprint was not recorded')
  store.confirmFingerprint(challenge.id, challenge.fingerprint)
  if (sftp) {
    const entry = '验收 中文.bin'
    demoFolder = await mkdtemp(join(projectRoot, 'ssh-demo-'))
    demoFile = join(demoFolder, entry)
    await writeFile(demoFile, Buffer.from([0, 88, 10, 255, 0, 3, 29]))
    sftp.set('/远端 空格.bin', Buffer.from([0, 111, 255, 10, 0, 9]))
  }
  console.log(JSON.stringify({ name, hostId, projectRoot, endpoint: `127.0.0.1:${fixture.port}`, demoFolder, demoFile }))
  await new Promise((resolve) => {
    process.once('SIGINT', resolve)
    process.once('SIGTERM', resolve)
  })
} finally {
  if (hostId) store.deleteHost(hostId)
  store.close()
  await fixture.close()
  if (demoFile) await unlink(demoFile).catch(() => {})
  if (demoFolder) await rmdir(demoFolder).catch(() => {})
  await rm(scratch, { recursive: true, force: true })
}
