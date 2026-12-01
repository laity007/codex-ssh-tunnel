import { BrokerError } from './broker-ipc.mjs'
import { hostThreadId, readHostCwd } from './codex-context.mjs'
import { canonicalDirectory } from './local-storage.mjs'
import { FileTransfers } from './file-transfers.mjs'
import { listProjectFiles, ProjectFileError } from './project-files.mjs'
import { performSftp } from './sftp-files.mjs'
import { sftpTools } from './sftp-tools.mjs'

const sftpMethods = new Set(sftpTools.map(({ name }) => name))
export function createBrokerOperations({ store, sessions, lookup = readHostCwd }) {
  const transfers = new FileTransfers()
  const destinations = new Set()
  const claimDestination = (key) => {
    if (destinations.has(key)) throw new ProjectFileError('SFTP_TARGET_BUSY')
    destinations.add(key)
    return () => destinations.delete(key)
  }
  return async ({ method, threadId, args }, signal) => {
    const id = hostThreadId({ threadId })
    if (!id) throw new BrokerError('HOST_THREAD_MISSING')
    async function resolveRoot() {
      try {
        return await canonicalDirectory(await lookup(id, store.getCodexExecutable()))
      } catch (error) {
        throw new BrokerError(error.code === 'HOST_CHAT_NOT_SAVED' ? error.code : 'HOST_PROJECT_UNAVAILABLE')
      }
    }
    const root = await resolveRoot()
    async function verifyProject() {
      if (await resolveRoot() !== root) throw new BrokerError('HOST_PROJECT_CHANGED')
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
    switch (method) {
      case 'list_project_files':
        return await listProjectFiles(root, args)
      case 'start_file_transfer':
        if (args.direction !== 'upload' && args.direction !== 'download') throw new BrokerError('SFTP_INVALID_DIRECTION')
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
