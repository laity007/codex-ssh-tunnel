import { brokerConfiguration, loadBrokerKey } from './broker-config.mjs'
import { startBrokerTransport } from './broker-ipc.mjs'
import { createBrokerOperations } from './broker-operations.mjs'
import { CodexThreadReader } from './codex-context.mjs'
import { HostStore } from './host-store.mjs'
import { SessionRegistry } from './session-registry.mjs'
import { WindowsSecrets } from './windows-secrets.mjs'

const { database, endpoint } = brokerConfiguration()
const secrets = new WindowsSecrets()
const key = await loadBrokerKey(database, { secrets, initialize: true })
const store = new HostStore(database)
const sessions = new SessionRegistry({ store, secrets })
const reader = new CodexThreadReader()
const handler = createBrokerOperations({ store, sessions, secrets, lookup: (id, executable) => reader.read(id, executable) })
let lastRequest = Date.now()
let requests = 0
let transport
try {
  transport = await startBrokerTransport(endpoint, key, async (operation, signal) => {
    requests++
    try {
      if (operation?.method === 'shutdown_local_service') {
        // The authenticated local controller receives its reply before the pipe closes.
        setTimeout(() => process.emit('SIGTERM'), 125)
        return { status: 'STOPPING' }
      }
      if (operation?.method === 'ping_local_service') return { status: 'RUNNING' }
      return await handler(operation, signal)
    } finally {
      requests--
      lastRequest = Date.now()
    }
  })
} catch (error) {
  store.close()
  key.fill(0)
  if (error.code !== 'EADDRINUSE') throw error
}
if (transport) {
  let stopping = false
  async function stop() {
    if (stopping) return
    stopping = true
    clearInterval(sweep)
    sessions.closeAll()
    reader.close()
    await transport.close()
    store.close()
    key.fill(0)
    if (process.connected) {
      await new Promise((resolve) => {
        process.once('disconnect', resolve)
        setTimeout(resolve, 150).unref()
        process.disconnect()
      })
    }
    process.exit(0)
  }
  const sweep = setInterval(() => {
    sessions.revalidate()
    if (!requests && !sessions.size && Date.now() - lastRequest > 120000) void stop()
  }, 500)
  sweep.unref()
  process.once('SIGINT', () => void stop())
  process.once('SIGTERM', () => void stop())
  if (process.connected) {
    process.once('disconnect', () => void stop())
    process.send({ ready: true })
  }
}
