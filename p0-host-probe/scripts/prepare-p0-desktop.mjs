import { execFile } from 'node:child_process'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const run = promisify(execFile)
const scriptDir = dirname(fileURLToPath(import.meta.url))
const probeRoot = dirname(scriptDir)
const defaultConfigPath = join(homedir(), '.codex-ssh-tunnel', 'p0-fixtures.json')
const defaultLogPath = join(homedir(), '.codex-ssh-tunnel', 'p0-probe-log.jsonl')
const stagingDir = join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'codex-ssh-p0-probe', 'marketplace')

const installFlag = process.argv.includes('--install')
const positional = process.argv.slice(2).filter((a) => !a.startsWith('--'))

async function findExecutable(name, candidates) {
  for (const candidate of candidates) {
    if (!candidate) continue
    try {
      await run(candidate, ['--version'], { windowsHide: true })
      return candidate
    } catch {
      // Keep checking.
    }
  }
  throw new Error(`Could not find ${name}. Pass it explicitly or add it to PATH.`)
}

const nodeExe = process.execPath
const codexExe = await findExecutable('codex.exe', [
  positional[0],
  process.env.CODEX_SSH_P0_PROBE_CODEX,
  'C:\\Program Files\\WindowsApps\\OpenAI.Codex_26.1120.6357.0_x64__2p2nqsd0c76g0\\app\\resources\\codex.exe',
  'codex',
])

if (positional[0] && !isAbsolute(positional[0])) {
  throw new Error('Codex executable path must be absolute when provided as an argument.')
}

const work = await mkdtemp(join(tmpdir(), 'codex-ssh-p0-desktop-'))
const projectA = join(work, 'main', 'P0-Project-A')
const projectB = join(work, 'main', 'P0-Project-B')
const projectC = join(work, 'main', 'P0-Project-C')
const worktreeA = join(work, 'wt', 'P0-Project-A')
await Promise.all([projectA, projectB, projectC, worktreeA].map((d) => mkdir(d, { recursive: true })))
for (const d of [projectA, projectB, projectC, worktreeA]) {
  await writeFile(join(d, 'README.md'), `# Synthetic P0 Probe Workspace (${d})\n`)
}

await mkdir(dirname(defaultConfigPath), { recursive: true })
await writeFile(defaultConfigPath, JSON.stringify({
  version: 1,
  workRoot: work,
  projectA,
  projectB,
  projectC,
  worktreeA,
  codexExecutable: codexExe,
  nodeExecutable: nodeExe,
  logPath: defaultLogPath,
}, null, 2) + '\n')

await rm(stagingDir, { recursive: true, force: true })
await cp(probeRoot, stagingDir, {
  recursive: true,
  filter: (src) => !src.endsWith('.md') || src.endsWith('README.md'),
})
const mcpPath = join(stagingDir, 'plugins', 'codex-ssh-p0-probe', '.mcp.json')
const mcp = JSON.parse(await readFile(mcpPath, 'utf8'))
// Pin resolved absolute node.exe so Desktop launches reliably even if node is absent from Windows GUI PATH.
mcp.mcpServers.codex_ssh_p0_probe.command = nodeExe
await writeFile(mcpPath, JSON.stringify(mcp, null, 2) + '\n')

if (installFlag) {
  await run(codexExe, ['plugin', 'marketplace', 'remove', 'codex-ssh-p0-probe-local'], { windowsHide: true }).catch(() => {})
  await run(codexExe, ['plugin', 'marketplace', 'add', resolve(stagingDir)], { windowsHide: true })
  await run(codexExe, ['plugin', 'add', 'codex-ssh-p0-probe@codex-ssh-p0-probe-local'], { windowsHide: true })
}

console.log(JSON.stringify({
  installed: installFlag,
  configPath: defaultConfigPath,
  logPath: defaultLogPath,
  stagedMarketplace: stagingDir,
  codexExecutable: codexExe,
  nodeExecutable: nodeExe,
  workspaces: { projectA, projectB, projectC, worktreeA },
  commands: {
    install: [
      `& "${codexExe}" plugin marketplace add "${stagingDir}"`,
      `& "${codexExe}" plugin add codex-ssh-p0-probe@codex-ssh-p0-probe-local`,
    ],
    cleanup: `& "${nodeExe}" "${join(scriptDir, 'cleanup-p0-desktop.mjs')}"`,
  },
}, null, 2))
