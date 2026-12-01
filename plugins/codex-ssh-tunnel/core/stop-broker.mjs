import { setTimeout as delay } from 'node:timers/promises'
import { brokerConfiguration, loadBrokerKey } from './broker-config.mjs'
import { callBroker } from './broker-ipc.mjs'

const { database, endpoint } = brokerConfiguration()
let key
try {
  key = await loadBrokerKey(database)
  await callBroker(endpoint, key, { method: 'shutdown_local_service' }, AbortSignal.timeout(3500))
  for (let attempt = 0; attempt < 15; attempt++) {
    await delay(100)
    try {
      await callBroker(endpoint, key, { method: 'ping_local_service' }, AbortSignal.timeout(800))
    } catch (error) {
      if (error.code === 'BROKER_UNAVAILABLE' || error.code === 'BROKER_CONNECTION_CLOSED') break
      throw error
    }
    if (attempt === 14) throw new Error('The local SSH service did not stop')
  }
} catch (error) {
  if (!['HOST_LIBRARY_UNAVAILABLE', 'BROKER_KEY_UNAVAILABLE', 'BROKER_UNAVAILABLE'].includes(error.code)) {
    process.stderr.write('Could not verify that the local SSH service stopped.\n')
    process.exitCode = 1
  }
} finally {
  key?.fill(0)
}
