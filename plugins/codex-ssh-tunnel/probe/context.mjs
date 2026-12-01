import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { hostThreadId, readHostCwd } from '../core/codex-context.mjs'
import { canonicalDirectory } from '../core/local-storage.mjs'

export const demoSessionId = 'm0-demo-session'
export const defaultConfig = join(homedir(), '.codex-ssh-tunnel', 'm0-fixtures.json')

export async function projectContext(meta, {
  configPath = process.env.CODEX_SSH_TUNNEL_PROBE_CONFIG || defaultConfig,
  readCwd = readHostCwd,
} = {}) {
  const threadId = hostThreadId(meta)
  if (!threadId) return { status: 'HOST_THREAD_MISSING' }

  let config
  try {
    config = JSON.parse(await readFile(configPath, 'utf8'))
    if (config?.version !== 1 || config.projectA === config.projectB ||
        config.codexExecutable !== undefined && !isAbsolute(config.codexExecutable)) {
      throw new Error('Invalid fixture file')
    }
  } catch {
    return { status: 'FIXTURES_NOT_CONFIGURED' }
  }

  let active
  let projectA
  let projectB
  try {
    [active, projectA, projectB] = await Promise.all([
      readCwd(threadId, config.codexExecutable || process.env.CODEX_SSH_TUNNEL_PROBE_CODEX)
        .then(canonicalDirectory),
      canonicalDirectory(config.projectA),
      canonicalDirectory(config.projectB),
    ])
  } catch {
    return { status: 'HOST_PROJECT_UNAVAILABLE' }
  }

  if (projectA === projectB) return { status: 'FIXTURES_NOT_CONFIGURED' }
  if (active === projectA) return { status: 'AUTHORIZED', project: 'A' }
  if (active === projectB) return { status: 'PROJECT_NOT_AUTHORIZED', project: 'B' }
  return { status: 'PROJECT_NOT_AUTHORIZED' }
}
