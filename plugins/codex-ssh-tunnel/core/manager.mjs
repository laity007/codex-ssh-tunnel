import { HostStoreError } from './host-store.mjs'
import { canonicalDirectory } from './local-storage.mjs'
import { openAuthorizedConnection } from './ssh-connection.mjs'
import { inspectOpenSshFile } from './openssh-config.mjs'

export function createManager({ store, secrets }) {
  return async function dispatch(method, params) {
    switch (method) {
      case 'snapshot':
        return {
          hosts: store.listManagedHosts().map((host) => ({ ...host, grants: store.listGrants(host.id) })),
          pendingFingerprints: store.pendingFingerprints(),
        }
      case 'inspectOpenSsh':
        return await inspectOpenSshFile(params.path)
      case 'saveHost': {
        const { secret, removeSecret, ...input } = params
        if (secret !== undefined && typeof secret !== 'string' || secret && removeSecret) {
          throw new HostStoreError('INVALID_SECRET_INPUT')
        }
        const protectedSecret = secret ? await secrets.seal(secret) : removeSecret ? null : undefined
        return { id: store.saveHost(input, protectedSecret) }
      }
      case 'deleteHost':
        return { deleted: store.deleteHost(params.hostId) }
      case 'grantHost': {
        const root = await projectRoot(params.projectRoot)
        store.grant(root, params.hostId)
        return { projectRoot: root }
      }
      case 'revokeHost':
        // A saved grant must remain revocable after its directory is moved or removed.
        return { revoked: store.revoke(params.projectRoot, params.hostId) }
      case 'checkHost': {
        const root = await projectRoot(params.projectRoot)
        const lease = store.connection(root, params.hostId)
        const client = await openAuthorizedConnection({ store, secrets, lease })
        try {
          store.recheck(lease)
          return { status: 'CONNECTED' }
        } finally {
          client.destroy()
        }
      }
      case 'confirmFingerprint':
        store.confirmFingerprint(params.id, params.fingerprint)
        return { status: 'TRUSTED' }
      case 'declineFingerprint':
        return { declined: store.declineFingerprint(params.id) }
      default:
        throw new HostStoreError('UNKNOWN_MANAGEMENT_ACTION')
    }
  }
}

async function projectRoot(path) {
  try {
    return await canonicalDirectory(path)
  } catch {
    throw new HostStoreError('PROJECT_DIRECTORY_UNAVAILABLE')
  }
}
