import { spawn } from 'node:child_process'
import { isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { stateDatabase } from './local-storage.mjs'

const dialogTimeoutMs = 10 * 60 * 1000

export class NativeDialogError extends Error {
  constructor(code) {
    super(code)
    this.code = code
  }
}

export async function runNativeDialog(request, { signal } = {}) {
  if (process.platform !== 'win32' || !process.env.SystemRoot || !isAbsolute(process.env.SystemRoot)) {
    throw new NativeDialogError('NATIVE_MANAGER_UNAVAILABLE')
  }
  const powershell = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const scriptPath = fileURLToPath(new URL('../manager/native-dialog.ps1', import.meta.url))
  const managerScriptPath = fileURLToPath(new URL('../manager/manager.ps1', import.meta.url))
  const managerStdioPath = fileURLToPath(new URL('./manager-stdio.mjs', import.meta.url))
  const databasePath = request.databasePath ?? await stateDatabase()

  if (request.action === 'open_manager') {
    const child = spawn(powershell, [
      '-NoLogo', '-NoProfile', '-STA', '-WindowStyle', 'Hidden',
      '-ExecutionPolicy', 'Bypass', '-File', managerScriptPath,
      process.execPath, request.codexExecutable ?? '',
    ], {
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
      env: { ...process.env, CODEX_SSH_DEFAULT_PROJECT_ROOT: request.projectRoot ?? '' },
    })
    child.unref()
    return { status: 'OPENED' }
  }

  signal?.throwIfAborted()
  return await new Promise((resolve, reject) => {
    const child = spawn(powershell, [
      '-NoLogo', '-NoProfile', '-STA', '-WindowStyle', 'Hidden',
      '-ExecutionPolicy', 'Bypass', '-File', scriptPath,
    ], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: false,
      env: {
        ...process.env,
        CODEX_SSH_DIALOG_DRAFT_CONTEXT: request.draftContext ? JSON.stringify(request.draftContext) : '',
      },
    })
    let stdout = ''
    let stderr = ''
    let settled = false
    const cleanup = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
    const fail = (error) => {
      if (settled) return
      settled = true
      cleanup()
      child.kill()
      reject(error)
    }
    const finish = (value) => {
      if (settled) return
      settled = true
      cleanup()
      resolve(value)
    }
    const onAbort = () => fail(new NativeDialogError('NATIVE_MANAGER_CANCELLED'))
    const timer = setTimeout(() => fail(new NativeDialogError('NATIVE_MANAGER_TIMEOUT')), dialogTimeoutMs)
    signal?.addEventListener('abort', onAbort, { once: true })
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk) => {
      if (stdout.length + chunk.length > 512 * 1024) {
        fail(new NativeDialogError('NATIVE_MANAGER_RESPONSE_LIMIT'))
        return
      }
      stdout += chunk
    })
    child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-4000) })
    child.once('error', () => fail(new NativeDialogError('NATIVE_MANAGER_SPAWN_FAILED')))
    child.stdin.on('error', () => fail(new NativeDialogError('NATIVE_MANAGER_STDIN_FAILED')))
    child.once('close', (code) => {
      const lines = stdout.trim().split(/\r?\n/).filter(Boolean)
      const last = lines.at(-1)
      if (!last) {
        fail(new NativeDialogError(code === 0 ? 'NATIVE_MANAGER_CANCELLED' : 'NATIVE_MANAGER_FAILED'))
        return
      }
      try {
        const parsed = JSON.parse(last)
        if (!parsed || typeof parsed !== 'object') throw new Error('Invalid JSON object')
        if (parsed.errorCode) {
          fail(new NativeDialogError(parsed.errorCode))
          return
        }
        finish(parsed)
      } catch {
        fail(new NativeDialogError('NATIVE_MANAGER_INVALID_RESPONSE'))
      }
    })
    child.stdin.end(JSON.stringify({
      ...request,
      nodeExecutable: process.execPath,
      managerStdioPath,
      databasePath,
    }) + '\n')
  })
}
