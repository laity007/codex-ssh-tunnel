import { randomUUID } from 'node:crypto'
import { HostStoreError } from './host-store.mjs'
import { canonicalDirectory } from './local-storage.mjs'
import { openAuthorizedConnection, openManagedTestConnection } from './ssh-connection.mjs'
import { inspectOpenSshFile } from './openssh-config.mjs'

const defaultManagedChallengeLifetimeMs = 5 * 60 * 1000

export function createManager({ store, secrets, challengeLifetimeMs = defaultManagedChallengeLifetimeMs }) {
  const managedChallenges = new Map()

  const pruneChallenges = (now = Date.now()) => {
    for (const [id, entry] of managedChallenges) {
      if (entry.expiresAt <= now) managedChallenges.delete(id)
    }
  }

  const invalidateChallenges = ({ hostId, requestKey } = {}) => {
    for (const [id, entry] of managedChallenges) {
      if ((hostId === undefined || entry.hostId === hostId) &&
          (requestKey === undefined || entry.requestKey === requestKey)) {
        managedChallenges.delete(id)
      }
    }
  }

  const runManagedTest = async ({ hostId, requestKey = 'default', now = Date.now(), timeout }) => {
    pruneChallenges(now)
    const target = store.managedConnectionTarget(hostId)
    let createdChallenge = null
    try {
      const client = await openManagedTestConnection({
        target,
        secrets,
        timeout,
        onUntrustedFingerprint: (fingerprint) => {
          createdChallenge = {
            id: randomUUID(),
            hostId: target.id,
            name: target.name,
            host: target.host,
            port: target.port,
            endpointVersion: target.version,
            fingerprint,
            previousFingerprint: target.fingerprint ?? null,
            requestKey,
            expiresAt: now + challengeLifetimeMs,
          }
          managedChallenges.set(createdChallenge.id, createdChallenge)
          return createdChallenge
        },
      })
      client.destroy()
      return { status: 'CONNECTED', endpointVersion: target.version, fingerprint: target.fingerprint }
    } catch (error) {
      if (createdChallenge && (error?.code === 'HOST_KEY_UNCONFIRMED' || error?.code === 'HOST_KEY_CHANGED')) {
        const { requestKey: _ignored, ...publicChallenge } = createdChallenge
        return { status: error.code, challenge: publicChallenge }
      }
      throw error
    }
  }

  return async function dispatch(method, params = {}) {
    switch (method) {
      case 'snapshot':
        return {
          hosts: store.listManagedHosts().map((host) => ({ ...host, grants: store.listGrants(host.id) })),
          pendingFingerprints: store.pendingFingerprints(),
        }
      case 'hostImpact':
        return store.hostImpact(params.hostId)
      case 'inspectOpenSsh':
        return await inspectOpenSshFile(params.path)
      case 'saveHost': {
        const { secret, removeSecret, expectedEndpointVersion, ...input } = params
        if (secret !== undefined && typeof secret !== 'string' || secret && removeSecret) {
          throw new HostStoreError('INVALID_SECRET_INPUT')
        }
        const protectedSecret = secret ? await secrets.seal(secret) : removeSecret ? null : undefined
        const id = store.saveHost(input, protectedSecret, { expectedEndpointVersion })
        invalidateChallenges({ hostId: id })
        return { id }
      }
      case 'deleteHost':
        invalidateChallenges({ hostId: params.hostId })
        return { deleted: store.deleteHost(params.hostId) }
      case 'grantHost': {
        const root = await projectRoot(params.projectRoot)
        store.grant(root, params.hostId)
        return { projectRoot: root }
      }
      case 'revokeHost':
        // A saved grant must remain revocable after its directory is moved or removed.
        return { revoked: store.revoke(params.projectRoot, params.hostId) }
      case 'applyProjectGrants': {
        const root = await projectRoot(params.projectRoot)
        return store.applyProjectGrants(root, {
          grantHostIds: params.grantHostIds,
          revokeHostIds: params.revokeHostIds,
          expectedGrantToken: params.expectedGrantToken ?? null,
          expectedHostVersions: params.expectedHostVersions ?? null,
        })
      }
      case 'checkHost': {
        if (!params.projectRoot) {
          return await runManagedTest({
            hostId: params.hostId,
            requestKey: params.requestKey ?? 'default',
            now: params.now,
            timeout: params.timeout,
          })
        }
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
      case 'testHostConnection':
        return await runManagedTest({
          hostId: params.hostId,
          requestKey: params.requestKey ?? 'default',
          now: params.now,
          timeout: params.timeout,
        })
      case 'confirmManagedFingerprint': {
        const now = params.now ?? Date.now()
        pruneChallenges(now)
        const entry = managedChallenges.get(params.id)
        managedChallenges.delete(params.id)
        const requestKey = params.requestKey ?? 'default'
        if (!entry || entry.hostId !== params.hostId || entry.endpointVersion !== params.endpointVersion ||
            entry.fingerprint !== params.fingerprint || entry.requestKey !== requestKey || entry.expiresAt <= now) {
          throw new HostStoreError('FINGERPRINT_CHALLENGE_UNAVAILABLE')
        }
        const confirmed = store.confirmHostFingerprint(entry.hostId, entry.endpointVersion, entry.fingerprint)
        invalidateChallenges({ hostId: entry.hostId })
        if (params.retest === false) return { status: 'TRUSTED', ...confirmed }
        const retest = await runManagedTest({
          hostId: entry.hostId,
          requestKey,
          now,
          timeout: params.timeout,
        })
        if (retest.status !== 'CONNECTED') {
          throw new HostStoreError(retest.status)
        }
        return { status: 'CONNECTED', ...confirmed }
      }
      case 'declineManagedFingerprint':
        return { declined: managedChallenges.delete(params.id) }
      case 'invalidateManagedChallenges':
        invalidateChallenges({ hostId: params.hostId, requestKey: params.requestKey })
        return { cleared: true }
      case 'confirmFingerprint':
        store.confirmFingerprint(params.id, params.fingerprint)
        invalidateChallenges()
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
