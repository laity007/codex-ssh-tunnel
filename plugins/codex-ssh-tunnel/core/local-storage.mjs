import { mkdir, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'

export function storageDirectory() {
  const local = process.platform === 'win32' ? join(homedir(), 'AppData', 'Local') : homedir()
  return join(local, 'codex-ssh-tunnel')
}

export async function stateDatabase(directory = storageDirectory()) {
  await mkdir(directory, { recursive: true, mode: 0o700 })
  return join(directory, 'hosts.sqlite')
}

export async function canonicalDirectory(path) {
  if (typeof path !== 'string' || !isAbsolute(path)) throw new Error('Expected an absolute directory')
  const canonical = await realpath(path)
  if (!(await stat(canonical)).isDirectory()) throw new Error('Expected an existing directory')
  return canonical
}
