import { spawn } from 'node:child_process'
import { isAbsolute, join } from 'node:path'

const limit = 128 * 1024
const protectionTimeout = 18000

export class WindowsSecretError extends Error {
  constructor(code, diagnostic) {
    super('Windows could not access the protected SSH credential.')
    this.code = code
    this.diagnostic = diagnostic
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
      throw new WindowsSecretError(code, 'WINDOWS_SECRET_ENVIRONMENT')
    }
    const powershell = join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    const script = `
      $ErrorActionPreference = 'Stop'
      [Console]::Error.WriteLine('DPAPI_STAGE_START')
      [void][Reflection.Assembly]::Load('System.Security, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b03f5f7f11d50a3a')
      [Console]::Error.WriteLine('DPAPI_STAGE_ASSEMBLY')
      $bytes = [Convert]::FromBase64String([Console]::In.ReadLine())
      [Console]::Error.WriteLine('DPAPI_STAGE_INPUT')
      $scope = [System.Security.Cryptography.DataProtectionScope]::CurrentUser
      try {
        $output = [System.Security.Cryptography.ProtectedData]::${method}($bytes, $null, $scope)
      } catch {
        $exception = $_.Exception
        if ($exception.InnerException) { $exception = $exception.InnerException }
        [Console]::Error.Write('DPAPI_' + $exception.HResult.ToString('X8'))
        exit 23
      }
      [Console]::Error.WriteLine('DPAPI_STAGE_PROTECTED')
      [Console]::Write([Convert]::ToBase64String($output))
    `
    const command = Buffer.from(script, 'utf16le').toString('base64')
    return await new Promise((resolve, reject) => {
      const child = spawn(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', command], {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      })
      const timeout = setTimeout(() => {
        const stage = failure.match(/DPAPI_STAGE_[A-Z]+/g)?.at(-1) ?? 'POWERSHELL_STARTUP'
        const diagnostic = child.exitCode === null ? 'TIMEOUT_' + stage : 'WINDOWS_SECRET_STREAM_TIMEOUT'
        child.kill()
        reject(new WindowsSecretError(code, diagnostic))
      }, protectionTimeout)
      let result = ''
      let failure = ''
      child.stdout.setEncoding('utf8')
      child.stderr.setEncoding('ascii')
      child.stderr.on('data', (chunk) => { failure = (failure + chunk).slice(-64) })
      child.stdout.on('data', (chunk) => {
        if (result.length + chunk.length > limit * 2) {
          child.kill()
          reject(new WindowsSecretError(code, 'WINDOWS_SECRET_RESPONSE_LIMIT'))
          return
        }
        result += chunk
      })
      child.once('error', () => {
        clearTimeout(timeout)
        reject(new WindowsSecretError(code, 'WINDOWS_SECRET_SPAWN'))
      })
      child.stdin.on('error', () => reject(new WindowsSecretError(code, 'WINDOWS_SECRET_STDIN')))
      child.once('close', (exitCode) => {
        clearTimeout(timeout)
        if (exitCode !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(result)) {
          const diagnostic = exitCode === 23 && failure.match(/DPAPI_[0-9A-F]{8}/)?.[0]
          reject(new WindowsSecretError(code, diagnostic || 'WINDOWS_SECRET_RESPONSE'))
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
