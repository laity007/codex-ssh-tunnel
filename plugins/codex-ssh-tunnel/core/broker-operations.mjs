import { BrokerError } from './broker-ipc.mjs'
import { hostThreadId, readHostCwd } from './codex-context.mjs'
import { canonicalDirectory } from './local-storage.mjs'

export function createBrokerOperations({ store, sessions, lookup = readHostCwd }) {
  return async ({ method, threadId, args }, signal) => {
    const id = hostThreadId({ threadId })
    if (!id) throw new BrokerError('HOST_THREAD_MISSING')
    let root
    try {
      root = await canonicalDirectory(await lookup(id, store.getCodexExecutable()))
    } catch {
      throw new BrokerError('HOST_PROJECT_UNAVAILABLE')
    }
    signal.throwIfAborted()
    switch (method) {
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
