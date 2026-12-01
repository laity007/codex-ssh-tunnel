import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { once } from 'node:events'
import { createConnection, createServer } from 'node:net'

const noncePattern = /^[0-9a-f]{48}$/
const proofPattern = /^[0-9a-f]{64}$/
const maxFrameBytes = 2 * 1024 * 1024
const handshakeTimeout = 5000
const requestTimeout = 125000

export class BrokerError extends Error {
  constructor(code) {
    super(code)
    this.code = code
  }
}

export async function startBrokerTransport(path, key, handler) {
  checkKey(key)
  const sockets = new Set()
  const server = createServer((socket) => {
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
    void serve(socket, key, handler)
  })
  server.maxConnections = 64
  server.listen({ path, exclusive: true })
  await once(server, 'listening')
  return {
    async close() {
      for (const socket of sockets) socket.destroy()
      await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
    },
  }
}

async function serve(socket, key, handler) {
  const channel = new JsonSocket(socket)
  const cancellation = new AbortController()
  socket.once('close', () => cancellation.abort(new BrokerError('BROKER_CLIENT_DISCONNECTED')))
  try {
    socket.setTimeout(handshakeTimeout)
    const hello = await channel.read()
    if (hello.type !== 'hello' || hello.version !== 1 || !noncePattern.test(hello.nonce)) {
      throw new BrokerError('BROKER_AUTH_FAILED')
    }
    const serverNonce = randomBytes(24).toString('hex')
    channel.write({
      type: 'challenge', nonce: serverNonce, proof: prove(key, 'server', hello.nonce, serverNonce),
    })
    const request = await channel.read()
    if (request.type !== 'request' ||
        !matches(request.proof, prove(key, 'client', hello.nonce, serverNonce))) {
      throw new BrokerError('BROKER_AUTH_FAILED')
    }
    socket.setTimeout(requestTimeout)
    try {
      const result = await handler(request.operation, cancellation.signal)
      channel.write({ type: 'result', result })
    } catch (error) {
      const code = /^[A-Z][A-Z0-9_]{3,60}$/.test(error?.code ?? '') ? error.code : 'BROKER_REQUEST_FAILED'
      channel.write({ type: 'error', code, transfer: transferDetails(error?.transfer) })
    }
    socket.end()
  } catch {
    socket.destroy()
  }
}

export async function callBroker(path, key, operation, signal) {
  checkKey(key)
  signal?.throwIfAborted()
  const socket = createConnection(path)
  const channel = new JsonSocket(socket)
  const terminate = () => socket.destroy()
  signal?.addEventListener('abort', terminate, { once: true })
  try {
    socket.setTimeout(handshakeTimeout)
    const clientNonce = randomBytes(24).toString('hex')
    channel.write({ type: 'hello', version: 1, nonce: clientNonce })
    const challenge = await channel.read()
    if (challenge.type !== 'challenge' || !noncePattern.test(challenge.nonce) ||
        !matches(challenge.proof, prove(key, 'server', clientNonce, challenge.nonce))) {
      throw new BrokerError('BROKER_AUTH_FAILED')
    }
    socket.setTimeout(requestTimeout)
    channel.write({
      type: 'request', operation, proof: prove(key, 'client', clientNonce, challenge.nonce),
    })
    const reply = await channel.read()
    signal?.throwIfAborted()
    if (reply.type === 'error') {
      const error = new BrokerError(/^[A-Z][A-Z0-9_]{3,60}$/.test(reply.code) ? reply.code : 'BROKER_REQUEST_FAILED')
      error.transfer = transferDetails(reply.transfer)
      throw error
    }
    if (reply.type !== 'result') throw new BrokerError('BROKER_INVALID_RESPONSE')
    return reply.result
  } catch (error) {
    signal?.throwIfAborted()
    throw error
  } finally {
    signal?.removeEventListener('abort', terminate)
    socket.destroy()
  }
}

function checkKey(key) {
  if (!Buffer.isBuffer(key) || key.length !== 32) throw new BrokerError('BROKER_KEY_UNAVAILABLE')
}

function transferDetails(value) {
  if (!value || !Number.isSafeInteger(value.transferredBytes) || value.transferredBytes < 0 ||
      typeof value.remoteMayContainPartial !== 'boolean') return undefined
  return { transferredBytes: value.transferredBytes, remoteMayContainPartial: value.remoteMayContainPartial }
}

function prove(key, peer, client, server) {
  return createHmac('sha256', key).update(`codex-ssh-tunnel:1:${peer}:${client}:${server}`).digest('hex')
}

function matches(received, expected) {
  return typeof received === 'string' && proofPattern.test(received) &&
    timingSafeEqual(Buffer.from(received, 'hex'), Buffer.from(expected, 'hex'))
}

class JsonSocket {
  #socket
  #buffer = ''
  #frames = []
  #waiting
  #failure

  constructor(socket) {
    this.#socket = socket
    socket.setEncoding('utf8')
    socket.on('data', (chunk) => this.#receive(chunk))
    socket.on('error', (error) => {
      const unavailable = ['ENOENT', 'ECONNREFUSED'].includes(error.code)
      this.#fail(new BrokerError(unavailable ? 'BROKER_UNAVAILABLE' : 'BROKER_CONNECTION_FAILED'))
    })
    socket.once('timeout', () => {
      this.#fail(new BrokerError('BROKER_TIMEOUT'))
      socket.destroy()
    })
    socket.once('close', () => this.#fail(new BrokerError('BROKER_CONNECTION_CLOSED')))
  }

  read() {
    if (this.#frames.length) return Promise.resolve(this.#frames.shift())
    if (this.#failure) return Promise.reject(this.#failure)
    return new Promise((resolve, reject) => { this.#waiting = { resolve, reject } })
  }

  write(value) {
    const frame = JSON.stringify(value) + '\n'
    if (Buffer.byteLength(frame) > maxFrameBytes) throw new BrokerError('BROKER_FRAME_TOO_LARGE')
    if (this.#failure) throw this.#failure
    this.#socket.write(frame)
  }

  #receive(chunk) {
    this.#buffer += chunk
    for (;;) {
      const newline = this.#buffer.indexOf('\n')
      const fragment = newline < 0 ? this.#buffer : this.#buffer.slice(0, newline)
      if (Buffer.byteLength(fragment) > maxFrameBytes || this.#frames.length >= 3) {
        this.#fail(new BrokerError('BROKER_FRAME_TOO_LARGE'))
        this.#socket.destroy()
        return
      }
      if (newline < 0) return
      this.#buffer = this.#buffer.slice(newline + 1)
      try {
        const value = JSON.parse(fragment)
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid frame')
        if (this.#waiting) {
          const waiter = this.#waiting
          this.#waiting = undefined
          waiter.resolve(value)
        } else this.#frames.push(value)
      } catch {
        this.#fail(new BrokerError('BROKER_INVALID_FRAME'))
        this.#socket.destroy()
        return
      }
    }
  }

  #fail(error) {
    this.#failure ??= error
    this.#waiting?.reject(this.#failure)
    this.#waiting = undefined
  }
}
