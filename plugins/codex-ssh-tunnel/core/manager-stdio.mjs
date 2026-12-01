import { createInterface } from 'node:readline'
import { HostStore } from './host-store.mjs'
import { stateDatabase } from './local-storage.mjs'
import { createManager } from './manager.mjs'
import { WindowsSecrets } from './windows-secrets.mjs'

const store = new HostStore(await stateDatabase())
if (process.argv[2]) store.setCodexExecutable(process.argv[2])
const dispatch = createManager({ store, secrets: new WindowsSecrets() })
const interfaces = createInterface({ input: process.stdin, crlfDelay: Infinity })

try {
  for await (const line of interfaces) {
    let response
    try {
      const { method, params = {} } = JSON.parse(line)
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
