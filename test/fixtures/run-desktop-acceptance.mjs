import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ssh2 from 'ssh2'
import { newFixtureKey, startLoopbackSsh } from './loopback-ssh.mjs'
import { createSftpFixture } from './sftp-fixture.mjs'

const scratch = await mkdtemp(join(tmpdir(), 'codex-ssh-clean-desktop-'))
const projectA = join(scratch, 'Project-A')
const projectB = join(scratch, 'Project-B')
const downloadFolder = join(projectA, 'downloads')
const filename = '验收 中文.bin'
const sample = Buffer.from([0, 88, 10, 255, 0, 3, 29])
const identityFile = join(scratch, 'fixture-client-key.pem')
const privateKey = newFixtureKey()
const hostKey = newFixtureKey()
let fixture

try {
  await Promise.all([mkdir(downloadFolder, { recursive: true }), mkdir(projectB)])
  const localFile = join(projectA, filename)
  await Promise.all([
    writeFile(identityFile, privateKey, { mode: 0o600, flag: 'wx' }),
    writeFile(localFile, sample),
    writeFile(join(projectB, 'README.md'), '# Project B has no fixture host grant\n'),
  ])
  fixture = await startLoopbackSsh({ hostKey, privateKey, sftp: createSftpFixture() })
  const publicHostKey = ssh2.utils.parseKey(hostKey).getPublicSSH()
  const fingerprint = 'SHA256:' + createHash('sha256').update(publicHostKey).digest('base64').replace(/=+$/, '')
  console.log(JSON.stringify({
    projectA, projectB, downloadFolder, localFile, filename,
    sha256: createHash('sha256').update(sample).digest('hex'),
    name: 'Clean Desktop SSH fixture', host: fixture.host, port: fixture.port, username: fixture.username,
    identityFile, fingerprint,
  }, null, 2))
  console.log('Keep this window open during acceptance. Press Enter to stop and remove the fixture identity file.')
  await new Promise((resolve) => {
    process.once('SIGINT', resolve)
    process.once('SIGTERM', resolve)
    process.stdin.once('data', resolve)
    process.stdin.once('end', resolve)
    process.stdin.resume()
  })
} finally {
  process.stdin.pause()
  try {
    await fixture?.close()
  } finally {
    await rm(identityFile, { force: true })
  }
}
