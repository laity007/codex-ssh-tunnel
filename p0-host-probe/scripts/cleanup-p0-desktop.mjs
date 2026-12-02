import { execFile } from 'node:child_process'
import { readFile, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)
const defaultConfigPath = join(homedir(), '.codex-ssh-tunnel', 'p0-fixtures.json')
const defaultLogPath = join(homedir(), '.codex-ssh-tunnel', 'p0-probe-log.jsonl')
const stagingDir = join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'codex-ssh-p0-probe')

let config = null
try {
  config = JSON.parse(await readFile(defaultConfigPath, 'utf8'))
} catch {
  // Missing config is fine during cleanup.
}

const codexExe = config?.codexExecutable ||
  process.env.CODEX_SSH_P0_PROBE_CODEX ||
  'C:\\Program Files\\WindowsApps\\OpenAI.Codex_26.1120.6357.0_x64__2p2nqsd0c76g0\\app\\resources\\codex.exe'

await run(codexExe, ['plugin', 'remove', 'codex-ssh-p0-probe@codex-ssh-p0-probe-local'], { windowsHide: true }).catch(() => {})
await run(codexExe, ['plugin', 'marketplace', 'remove', 'codex-ssh-p0-probe-local'], { windowsHide: true }).catch(() => {})

if (config?.workRoot) await rm(config.workRoot, { recursive: true, force: true }).catch(() => {})
await rm(defaultConfigPath, { force: true }).catch(() => {})
await rm(defaultLogPath, { force: true }).catch(() => {})
await rm(stagingDir, { recursive: true, force: true }).catch(() => {})

console.log(JSON.stringify({ cleaned: true, removedWorkRoot: config?.workRoot ?? null }))
