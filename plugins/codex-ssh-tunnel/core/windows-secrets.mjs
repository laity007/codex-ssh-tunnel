import { spawn } from 'node:child_process'
import { isAbsolute, join } from 'node:path'

const limit = 128 * 1024

export class WindowsSecretError extends Error {
  constructor(code) {
    super('Windows could not access the protected SSH credential.')
    this.code = code
  }
}

export class WindowsSecrets {
  async seal(value) {
    if (typeof value !== 'string' || !value.length) throw new TypeError('Expected a nonempty credential')
    return await protect('Protect', Buffer.from(value, 'utf8'), 'SECRET_PROTECTION_FAILED')
  }

  async open(blob) {
    const plain = await protect('Unprotect', Buffer.from(blob), 'SECRET_UNAVAILABLE')
    try {
      return plain.toString('utf8')
    } finally {
      plain.fill(0)
    }
  }
}

async function protect(method, bytes, code) {
  try {
    const systemRoot = process.env.SystemRoot
    if (process.platform !== 'win32' || !systemRoot || !isAbsolute(systemRoot) ||
        bytes.length === 0 || bytes.length > limit) {
      throw new WindowsSecretError(code)
    }
    const powershell = join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    const script = `
      $ErrorActionPreference = 'Stop'
      Add-Type -AssemblyName System.Security
      $bytes = [Convert]::FromBase64String([Console]::In.ReadLine())
      $scope = [System.Security.Cryptography.DataProtectionScope]::CurrentUser
      $output = [System.Security.Cryptography.ProtectedData]::${method}($bytes, $null, $scope)
      [Console]::Write([Convert]::ToBase64String($output))
    `
    const command = Buffer.from(script, 'utf16le').toString('base64')
    return await new Promise((resolve, reject) => {
      const child = spawn(powershell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', command], {
        stdio: ['pipe', 'pipe', 'ignore'],
        windowsHide: true,
      })
      const timeout = setTimeout(() => {
        child.kill()
        reject(new WindowsSecretError(code))
      }, 8000)
      let result = ''
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (chunk) => {
        if (result.length + chunk.length > limit * 2) {
          child.kill()
          reject(new WindowsSecretError(code))
          return
        }
        result += chunk
      })
      child.once('error', () => {
        clearTimeout(timeout)
        reject(new WindowsSecretError(code))
      })
      child.stdin.on('error', () => reject(new WindowsSecretError(code)))
      child.once('close', (exitCode) => {
        clearTimeout(timeout)
        if (exitCode !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(result)) {
          reject(new WindowsSecretError(code))
          return
        }
        resolve(Buffer.from(result, 'base64'))
      })
      child.stdin.end(bytes.toString('base64') + '\n')
    })
  } finally {
    bytes.fill(0)
  }
}
