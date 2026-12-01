import { createHash, randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { BrokerError } from './broker-ipc.mjs'
import { HostStore } from './host-store.mjs'
import { storageDirectory } from './local-storage.mjs'
import { WindowsSecrets } from './windows-secrets.mjs'

export function brokerConfiguration(directory = storageDirectory()) {
  const suffix = createHash('sha256').update(directory).digest('hex').slice(0, 24)
  return {
    database: join(directory, 'hosts.sqlite'),
    endpoint: process.platform === 'win32'
      ? '\\\\.\\pipe\\codex-ssh-tunnel-v2-' + suffix
      : join(directory, 'broker-v2.sock'),
  }
}

export async function loadBrokerKey(database, { secrets = new WindowsSecrets(), initialize = false } = {}) {
  let store
  try {
    store = new HostStore(database, { readOnly: true })
  } catch {
    throw new BrokerError('HOST_LIBRARY_UNAVAILABLE')
  }
  let protectedKey
  try {
    protectedKey = store.getBrokerKey()
  } finally {
    store.close()
  }
  if (!protectedKey && initialize) {
    const candidate = await secrets.seal(randomBytes(32).toString('base64url'))
    const writer = new HostStore(database)
    try {
      protectedKey = writer.initializeBrokerKey(candidate)
    } finally {
      writer.close()
    }
  }
  if (!protectedKey) throw new BrokerError('BROKER_KEY_UNAVAILABLE')
  const base64 = await secrets.open(protectedKey)
  const key = Buffer.from(base64, 'base64url')
  if (key.length !== 32) throw new BrokerError('BROKER_KEY_UNAVAILABLE')
  return key
}
