import { spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { brokerConfiguration, loadBrokerKey } from './broker-config.mjs'
import { BrokerError, callBroker } from './broker-ipc.mjs'

const servicePath = fileURLToPath(new URL('./broker-service.mjs', import.meta.url))

export class BrokerClient {
  #config
  #key
  #lastLaunch = 0

  constructor(config = brokerConfiguration()) {
    this.#config = config
  }

  async call(operation, signal) {
    this.#key ??= loadBrokerKey(this.#config.database, { initialize: true }).catch((error) => {
      this.#key = undefined
      throw error
    })
    const key = await this.#key
    const endpoint = this.#config.endpoint
    try {
      return await callBroker(endpoint, key, operation, signal)
    } catch (error) {
      if (error.code !== 'BROKER_UNAVAILABLE') throw error
    }

    if (Date.now() - this.#lastLaunch > 8000) {
      this.#lastLaunch = Date.now()
      const service = spawn(process.execPath, [servicePath], {
        stdio: 'ignore', detached: true, windowsHide: true,
      })
      service.once('error', () => { this.#lastLaunch = 0 })
      service.unref()
    }
    for (let attempt = 0; attempt < 24; attempt++) {
      await delay(150, undefined, { signal })
      try {
        return await callBroker(endpoint, key, operation, signal)
      } catch (error) {
        if (error.code !== 'BROKER_UNAVAILABLE') throw error
      }
    }
    throw new BrokerError('BROKER_STARTUP_FAILED')
  }
}
