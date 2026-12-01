import { basename, join } from 'node:path'
import { hostThreadId, readHostCwd } from './codex-context.mjs'
import { HostStore } from './host-store.mjs'
import { canonicalDirectory, storageDirectory } from './local-storage.mjs'

export async function listProjectHosts(meta, {
  path = join(storageDirectory(), 'hosts.sqlite'),
  lookup = readHostCwd,
} = {}) {
  const threadId = hostThreadId(meta)
  if (!threadId) return { status: 'HOST_THREAD_MISSING', hosts: [] }
  let store
  try {
    store = new HostStore(path, { readOnly: true })
  } catch {
    return { status: 'HOST_LIBRARY_UNAVAILABLE', hosts: [] }
  }
  try {
    let root
    try {
      root = await canonicalDirectory(await lookup(threadId, store.getCodexExecutable()))
    } catch (error) {
      return { status: error.code === 'HOST_CHAT_NOT_SAVED' ? error.code : 'HOST_PROJECT_UNAVAILABLE', hosts: [] }
    }
    const hosts = store.listHosts(root)
    return { status: 'OK', hosts, projectName: basename(root) || root }
  } finally {
    store.close()
  }
}
