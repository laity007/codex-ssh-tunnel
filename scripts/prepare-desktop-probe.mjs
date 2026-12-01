import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { defaultConfig } from '../plugins/codex-ssh-tunnel/probe/context.mjs'

const args = process.argv.slice(2)
if (args.length > 2 || args[1] && !isAbsolute(args[1])) {
  throw new Error('Usage: node scripts/prepare-desktop-probe.mjs [fixture-config] [absolute-codex-executable]')
}
const target = args[0] && args[0] !== '--default' ? resolve(args[0]) : defaultConfig
const codexExecutable = args[1]
const work = await mkdtemp(join(tmpdir(), 'codex-ssh-desktop-'))
const projectA = join(work, 'M0-Project-A')
const projectB = join(work, 'M0-Project-B')
await Promise.all([mkdir(projectA), mkdir(projectB), mkdir(dirname(target), { recursive: true })])
for (const directory of [projectA, projectB]) {
  await writeFile(join(directory, 'README.md'), '# Synthetic Codex SSH probe project\n')
}
await writeFile(target, JSON.stringify({ version: 1, projectA, projectB, codexExecutable }, null, 2) + '\n', {
  flag: 'wx',
})
console.log(JSON.stringify({ config: target, projectA, projectB }, null, 2))
