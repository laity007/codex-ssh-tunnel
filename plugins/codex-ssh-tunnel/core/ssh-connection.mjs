import { createHash } from 'node:crypto'
import { open } from 'node:fs/promises'
import ssh2 from 'ssh2'

export class SshConnectionError extends Error {
  constructor(code, details = {}) {
    super(code)
    this.code = code
    Object.assign(this, details)
  }
}

export async function openAuthorizedConnection({ store, secrets, lease, signal, timeout = 12000 }) {
  signal?.throwIfAborted()
  store.recheck(lease)
  const auth = await credentialsFor(lease, secrets)
  try {
    signal?.throwIfAborted()
    store.recheck(lease)
    return await new Promise((resolve, reject) => {
      const client = new ssh2.Client()
      let verificationError
      const cleanup = () => {
        client.off('ready', onReady)
        client.off('error', onError)
        client.off('close', onClose)
        signal?.removeEventListener('abort', onAbort)
      }
      const fail = (error) => {
        cleanup()
        client.destroy()
        reject(error)
      }
      const onReady = () => {
        try {
          store.recheck(lease)
          signal?.throwIfAborted()
        } catch (error) {
          fail(error)
          return
        }
        cleanup()
        resolve(client)
      }
      const onError = (error) => {
        fail(verificationError ?? new SshConnectionError(connectionErrorCode(error)))
      }
      const onClose = () => fail(verificationError ?? new SshConnectionError('SSH_CONNECTION_CLOSED'))
      const onAbort = () => fail(signal.reason ?? new SshConnectionError('SSH_CONNECTION_CANCELLED'))
      client.on('error', () => {})
      client.once('error', onError)
      client.once('close', onClose)
      client.once('ready', onReady)
      signal?.addEventListener('abort', onAbort, { once: true })
      try {
        client.connect({
          host: lease.host,
          port: lease.port,
          username: lease.username,
          readyTimeout: timeout,
          ...auth,
          hostVerifier: (key) => {
            const fingerprint = 'SHA256:' + createHash('sha256').update(key).digest('base64').replace(/=$/, '')
            try {
              const status = store.observeFingerprint(lease, fingerprint)
              if (status.status === 'TRUSTED') return true
              verificationError = new SshConnectionError(status.status)
            } catch (error) {
              verificationError = error
            }
            return false
          },
        })
      } catch {
        fail(new SshConnectionError('SSH_CREDENTIAL_INVALID'))
      }
    })
  } finally {
    auth.privateKey?.fill(0)
  }
}

function connectionErrorCode(error) {
  if (error.level === 'client-authentication') return 'SSH_AUTHENTICATION_FAILED'
  if (error.level === 'client-timeout' || error.code === 'ETIMEDOUT') return 'SSH_CONNECTION_TIMEOUT'
  if (error.code === 'ECONNREFUSED') return 'SSH_CONNECTION_REFUSED'
  return 'SSH_CONNECTION_FAILED'
}

async function credentialsFor(lease, secrets) {
  const protectedValue = lease.secret ? await secrets.open(lease.secret) : undefined
  if (lease.authMethod === 'password') {
    if (!protectedValue) throw new SshConnectionError('SECRET_UNAVAILABLE')
    return { password: protectedValue }
  }
  let descriptor
  try {
    descriptor = await open(lease.identityFile, 'r')
    const metadata = await descriptor.stat()
    if (!metadata.isFile() || metadata.size < 1 || metadata.size > 128 * 1024) {
      throw new Error('Invalid private key size')
    }
    const privateKey = Buffer.alloc(metadata.size)
    const { bytesRead } = await descriptor.read(privateKey)
    if (bytesRead !== privateKey.length) {
      privateKey.fill(0)
      throw new Error('Private key size changed')
    }
    return { privateKey, passphrase: protectedValue }
  } catch {
    throw new SshConnectionError('SSH_IDENTITY_FILE_UNAVAILABLE')
  } finally {
    await descriptor?.close()
  }
}
