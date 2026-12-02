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
  return await connectSshTarget({
    target: lease,
    secrets,
    signal,
    timeout,
    recheckBeforeReady: () => store.recheck(lease),
    verifyHostKey: (fingerprint) => {
      const status = store.observeFingerprint(lease, fingerprint)
      if (status.status !== 'TRUSTED') {
        throw new SshConnectionError(status.status, { challengeId: status.challengeId, fingerprint })
      }
    },
  })
}

export async function openManagedTestConnection({
  target, secrets, onUntrustedFingerprint, signal, timeout = 12000,
}) {
  return await connectSshTarget({
    target,
    secrets,
    signal,
    timeout,
    verifyHostKey: (fingerprint) => {
      if (target.fingerprint === fingerprint) return
      const challenge = onUntrustedFingerprint?.(fingerprint)
      throw new SshConnectionError(target.fingerprint ? 'HOST_KEY_CHANGED' : 'HOST_KEY_UNCONFIRMED',
        challenge ? { challenge } : {})
    },
  })
}

export async function probeSshHostKey({ target, signal }) {
  let fingerprint
  try {
    await connectSshTarget({
      target,
      signal,
      verifyOnly: true,
      verifyHostKey: (observed) => {
        fingerprint = observed
        // Stop during key exchange, before any authentication request.
        throw new SshConnectionError('SSH_KEY_OBSERVED')
      },
    })
  } catch (error) {
    if (error.code !== 'SSH_KEY_OBSERVED') throw error
  }
  return fingerprint
}

async function connectSshTarget({ target, secrets, verifyHostKey, recheckBeforeReady, signal, timeout = 12000, verifyOnly = false }) {
  signal?.throwIfAborted()
  recheckBeforeReady?.()
  const auth = verifyOnly ? {} : await credentialsFor(target, secrets)
  try {
    signal?.throwIfAborted()
    recheckBeforeReady?.()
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
          recheckBeforeReady?.()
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
          host: target.host,
          port: target.port,
          username: target.username,
          readyTimeout: timeout,
          ...auth,
          hostVerifier: (key) => {
            const fingerprint = 'SHA256:' + createHash('sha256').update(key).digest('base64').replace(/=$/, '')
            try {
              verifyHostKey(fingerprint)
              return true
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
