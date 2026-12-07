import { createInterface } from 'node:readline'
import { resolveHostProject } from './codex-context.mjs'
import { HostStore, HostStoreError } from './host-store.mjs'
import { stateDatabase } from './local-storage.mjs'
import { createManager } from './manager.mjs'
import { WindowsSecrets } from './windows-secrets.mjs'

const store = new HostStore(await stateDatabase())
if (process.argv[2]) store.setCodexExecutable(process.argv[2])
const dispatch = createManager({ store, secrets: new WindowsSecrets() })
const interfaces = createInterface({ input: process.stdin, crlfDelay: Infinity })
const draftContext = JSON.parse(process.env.CODEX_SSH_DIALOG_DRAFT_CONTEXT || 'null')

const guardedMethods = new Set([
  'applyProjectGrants', 'saveHost', 'deleteHost', 'grantHost', 'revokeHost',
  'confirmFingerprint', 'confirmManagedFingerprint', 'testHostConnection',
])

async function verifyThreadContext(params = {}) {
  if (!params.expectedProjectRoot || !params.threadId) return
  let actualRoot
  try {
    // Only the launching native dialog supplies draft context. The guarded RPC
    // always re-reads saved state and checks the exact project shown for approval.
    const draftCwd = params.threadId === draftContext?.threadId ? draftContext.cwd : undefined
    const project = await resolveHostProject(params.threadId, params.codexExecutable ?? store.getCodexExecutable(), { draftCwd })
    actualRoot = project.root
  } catch (error) {
    throw new HostStoreError(error.code === 'HOST_CHAT_NOT_SAVED' ? error.code : 'HOST_PROJECT_UNAVAILABLE')
  }
  if (actualRoot !== params.expectedProjectRoot || (params.projectRoot && params.projectRoot !== actualRoot)) {
    await dispatch('invalidateManagedChallenges', { requestKey: params.expectedProjectRoot })
    throw new HostStoreError('HOST_PROJECT_CHANGED')
  }
}

try {
  for await (const line of interfaces) {
    if (!line.trim()) continue
    let response
    try {
      const { method, params = {} } = JSON.parse(line)
      if (guardedMethods.has(method)) await verifyThreadContext(params)
      response = { ok: true, result: await dispatch(method, params) }
    } catch (error) {
      const code = /^[A-Z][A-Z0-9_]{3,60}$/.test(error.code ?? '') ? error.code : 'MANAGEMENT_REQUEST_FAILED'
      response = { ok: false, code }
    }
    process.stdout.write(JSON.stringify(response) + '\n')
  }
} finally {
  store.close()
}
