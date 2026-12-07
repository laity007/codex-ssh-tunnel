import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { BrokerError } from './broker-ipc.mjs'
import { hostThreadId, resolveHostProject } from './codex-context.mjs'
import { HostStoreError } from './host-store.mjs'
import { runNativeDialog } from './native-dialog.mjs'
import { inspectOpenSshFile } from './openssh-config.mjs'
import { FileTransfers } from './file-transfers.mjs'
import { listProjectFiles, ProjectFileError } from './project-files.mjs'
import { performSftp } from './sftp-files.mjs'
import { sftpTools } from './sftp-tools.mjs'
import { openAuthorizedConnection, probeSshHostKey } from './ssh-connection.mjs'
import { workbenchAppTools } from './workbench-tools.mjs'

const sftpMethods = new Set(sftpTools.map(({ name }) => name))
const workbenchMethods = new Set(workbenchAppTools.map(({ name }) => name))
const supportedLanguages = new Set(['auto', 'zh-CN', 'en'])

export function createBrokerOperations({ store, sessions, secrets, lookup, nativeDialog = runNativeDialog }) {
  const transfers = new FileTransfers()
  const destinations = new Set()
  const claimDestination = (key) => {
    if (destinations.has(key)) throw new ProjectFileError('SFTP_TARGET_BUSY')
    destinations.add(key)
    return () => destinations.delete(key)
  }

  async function previewOpenSsh(pathArg, root) {
    const defaultPath = join(homedir(), '.ssh', 'config')
    const targetPath = pathArg || defaultPath
    let parsed
    try {
      parsed = await inspectOpenSshFile(targetPath)
    } catch (error) {
      if (!pathArg && error?.code === 'ENOENT') {
        return { path: defaultPath, missing: true, entries: [] }
      }
      throw error
    }
    const existing = store.listManagedSnapshot(root).hosts
    return {
      path: targetPath,
      missing: false,
      entries: parsed.entries.map((entry) => {
        const endpointMatch = existing.find((item) => item.host === entry.host && item.port === entry.port && item.username === entry.username)
        const nameMatch = existing.find((item) => item.name === entry.name)
        const matched = endpointMatch ?? nameMatch
        return {
          ...entry,
          existingHostId: matched?.id ?? null,
          collision: endpointMatch ? 'endpoint' : nameMatch ? 'name' : null,
        }
      }),
    }
  }

  return async ({ method, threadId, args, draftCwd }, signal) => {
    const id = hostThreadId({ threadId })
    if (!id) throw new BrokerError('HOST_THREAD_MISSING')
    signal.throwIfAborted()
    if (method === 'set_ui_preference') {
      if (!supportedLanguages.has(args?.language)) throw new HostStoreError('INVALID_UI_PREFERENCE')
      store.setSetting('v2.language', args.language)
      return { language: args.language }
    }
    async function resolveProject() {
      try {
        return await resolveHostProject(id, store.getCodexExecutable(), { lookup, draftCwd })
      } catch (error) {
        throw new BrokerError(error.code === 'HOST_CHAT_NOT_SAVED' ? error.code : 'HOST_PROJECT_UNAVAILABLE')
      }
    }
    const { root, isDraft } = await resolveProject()
    async function verifyProject() {
      if ((await resolveProject()).root !== root) throw new BrokerError('HOST_PROJECT_CHANGED')
    }
    signal.throwIfAborted()
    const runSftp = (name, callSignal, progress) => {
      const deadline = new AbortController()
      const timeout = setTimeout(() => deadline.abort(new ProjectFileError('SFTP_TIMEOUT')), 120000)
      return sessions.useSftp(root, args.sessionId, async (sftp, active, recheck, hostId) => {
        const authorize = async () => {
          await verifyProject()
          recheck()
        }
        const result = await performSftp(name, args, {
          sftp, root, signal: active, recheck: authorize, progress, hostId, claimDestination,
        })
        await authorize()
        return result
      },
      AbortSignal.any([callSignal, deadline.signal])).finally(() => clearTimeout(timeout))
    }
    if (sftpMethods.has(method)) return await runSftp(method, signal)
    if (workbenchMethods.has(method)) {
      if (method === 'workbench_snapshot') {
        sessions.revalidate()
        const snapshot = store.listManagedSnapshot(root)
        const pendingFingerprints = store.pendingFingerprints().filter((item) => item.projectRoot === root)
        const activeSessions = sessions.list(root)
        const activeTransfers = transfers.list(root)
        await verifyProject()
        return {
          status: 'OK',
          projectRoot: root,
          projectName: basename(root) || root,
          grantToken: snapshot.grantToken,
          hosts: snapshot.hosts.map(({ fingerprint: _fingerprint, ...host }) => host),
          pendingFingerprints,
          sessions: activeSessions,
          transfers: activeTransfers,
          uiPreferences: { language: store.getSetting('v2.language') ?? 'auto' },
        }
      }
      if (method === 'inspect_openssh_preview') {
        const preview = await previewOpenSsh(args?.path, root)
        await verifyProject()
        return preview
      }
      if (method === 'inspect_host_connection') {
        let lease
        try {
          lease = store.connection(root, args.hostId)
        } catch (error) {
          if (error.code !== 'HOST_NOT_AUTHORIZED') throw error
        }
        const target = lease ?? store.hostImpact(args.hostId)
        if ((lease?.version ?? target.endpointVersion) !== args.expectedEndpointVersion) {
          throw new HostStoreError('HOST_CONFLICT')
        }
        if (!lease) {
          const fingerprint = await probeSshHostKey({ target, signal })
          await verifyProject()
          const latest = store.hostImpact(args.hostId)
          if (latest.endpointVersion !== target.endpointVersion) throw new HostStoreError('HOST_CONFLICT')
          if (target.fingerprint === fingerprint) return { status: 'SSH_HOST_REACHABLE', authorized: false }
          return {
            status: target.fingerprint ? 'HOST_KEY_CHANGED' : 'HOST_KEY_UNCONFIRMED',
            authorized: false,
            fingerprint,
            previousFingerprint: target.fingerprint,
          }
        }
        try {
          const client = await openAuthorizedConnection({ store, secrets, lease, signal })
          client.destroy()
          await verifyProject()
          store.recheck(lease)
          return { status: 'CONNECTED', authorized: true }
        } catch (error) {
          if (error.code !== 'HOST_KEY_CHANGED' && error.code !== 'HOST_KEY_UNCONFIRMED') throw error
          await verifyProject()
          store.recheck(lease)
          return {
            status: error.code, authorized: true, challengeId: error.challengeId,
            fingerprint: error.fingerprint, previousFingerprint: lease.fingerprint,
          }
        }
      }
      if (method === 'workbench_action') {
        const projectName = basename(root) || root
        const baseRequest = {
          action: args.action,
          projectRoot: root,
          projectName,
          threadId: id,
          codexExecutable: store.getCodexExecutable() ?? '',
          ...(isDraft && { draftContext: { threadId: id, cwd: draftCwd } }),
        }
        let dialogRequest
        switch (args.action) {
          case 'save_grants': {
            const snapshot = store.listManagedSnapshot(root)
            if (args.expectedGrantToken != null && args.expectedGrantToken !== snapshot.grantToken) {
              throw new HostStoreError('GRANT_CONFLICT', 'Project authorizations changed before confirmation.')
            }
            const grantHostIds = [...new Set(args.grantHostIds ?? [])]
            const revokeHostIds = [...new Set(args.revokeHostIds ?? [])]
            const byId = new Map(snapshot.hosts.map((host) => [host.id, host]))
            for (const hostId of [...grantHostIds, ...revokeHostIds]) {
              const host = byId.get(hostId)
              if (!host) throw new HostStoreError('HOST_NOT_FOUND')
              if (args.expectedHostVersions && Object.hasOwn(args.expectedHostVersions, hostId) &&
                  host.endpointVersion !== args.expectedHostVersions[hostId]) {
                throw new HostStoreError('HOST_CONFLICT', 'Host configuration changed before confirmation.')
              }
            }
            const revokeSet = new Set(revokeHostIds)
            const activeSessionCountToClose = sessions.list(root).filter((item) => revokeSet.has(item.hostId)).length
            dialogRequest = {
              ...baseRequest,
              grantHostIds,
              revokeHostIds,
              grantHosts: grantHostIds.map((hostId) => byId.get(hostId)),
              revokeHosts: revokeHostIds.map((hostId) => byId.get(hostId)),
              expectedGrantToken: args.expectedGrantToken ?? snapshot.grantToken,
              expectedHostVersions: args.expectedHostVersions ?? null,
              activeSessionCountToClose,
            }
            break
          }
          case 'edit_host': {
            if (args.hostId) {
              const impact = store.hostImpact(args.hostId)
              if (args.expectedEndpointVersion != null && impact.endpointVersion !== args.expectedEndpointVersion) {
                throw new HostStoreError('HOST_CONFLICT', 'Host configuration changed before editing.')
              }
              const { grants: _hiddenGrants, ...publicImpact } = impact
              dialogRequest = {
                ...baseRequest,
                mode: 'edit',
                host: { ...publicImpact, ...(args.draft ?? {}), id: impact.id },
                expectedEndpointVersion: impact.endpointVersion,
                activeSessionsCount: sessions.countForHost(args.hostId),
              }
            } else {
              dialogRequest = {
                ...baseRequest,
                mode: 'create',
                host: args.draft ?? {},
                expectedEndpointVersion: null,
                activeSessionsCount: 0,
              }
            }
            break
          }
          case 'delete_host': {
            const impact = store.hostImpact(args.hostId)
            if (args.expectedEndpointVersion != null && impact.endpointVersion !== args.expectedEndpointVersion) {
              throw new HostStoreError('HOST_CONFLICT', 'Host configuration changed before delete.')
            }
            const { grants: _hiddenGrants, ...publicImpact } = impact
            dialogRequest = {
              ...baseRequest,
              host: publicImpact,
              activeSessionsCount: sessions.countForHost(args.hostId),
            }
            break
          }
          case 'import_openssh': {
            const preview = await previewOpenSsh(args.openSshPath, root)
            dialogRequest = {
              ...baseRequest,
              openSshPath: preview.path,
              missing: preview.missing,
              entries: preview.entries,
            }
            break
          }
          case 'test_host': {
            const impact = store.hostImpact(args.hostId)
            if (args.expectedEndpointVersion != null && impact.endpointVersion !== args.expectedEndpointVersion) {
              throw new HostStoreError('HOST_CONFLICT')
            }
            const { grants: _hiddenGrants, ...publicImpact } = impact
            dialogRequest = { ...baseRequest, host: publicImpact }
            break
          }
          case 'review_fingerprint': {
            const challenge = store.pendingFingerprints().find((item) => item.id === args.challengeId && item.projectRoot === root)
            if (!challenge) throw new HostStoreError('FINGERPRINT_CHALLENGE_UNAVAILABLE')
            dialogRequest = { ...baseRequest, challenge }
            break
          }
          case 'open_manager':
            dialogRequest = baseRequest
            break
          default:
            throw new BrokerError('BROKER_UNKNOWN_OPERATION')
        }
        const result = await nativeDialog(dialogRequest, { signal })
        sessions.revalidate()
        await verifyProject()
        return result
      }
    }
    switch (method) {
      case 'list_project_files':
        return await listProjectFiles(root, args)
      case 'start_file_transfer':
        if (args.direction !== 'upload' && args.direction !== 'download') throw new BrokerError('SFTP_INVALID_DIRECTION')
        sessions.assertSftp(root, args.sessionId)
        return transfers.begin(root, (active, progress) => runSftp('sftp_' + args.direction, active, progress))
      case 'file_transfer_status':
        return transfers.status(root, args.transferId)
      case 'cancel_file_transfer':
        return transfers.cancel(root, args.transferId)
      case 'list_hosts':
        return { status: 'OK', hosts: store.listHosts(root) }
      case 'list_sessions':
        return { sessions: sessions.list(root) }
      case 'create_session':
        return await sessions.create(root, args, signal)
      case 'close_session':
        return sessions.close(root, args)
      case 'exec':
        return await sessions.exec(root, args, signal)
      case 'read_session':
        return await sessions.read(root, args, signal)
      case 'send_input':
        return await sessions.send(root, args, signal)
      case 'resize_session':
        return await sessions.resize(root, args, signal)
      default:
        throw new BrokerError('BROKER_UNKNOWN_OPERATION')
    }
  }
}
