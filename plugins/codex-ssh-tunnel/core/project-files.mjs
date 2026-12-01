import { lstat, readdir, realpath } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'

export class ProjectFileError extends Error {
  constructor(code) {
    super(code)
    this.code = code
  }
}

export async function checkedProjectPath(root, input, { missing = false, kind } = {}) {
  const parts = projectParts(input)
  let current = root
  for (const [index, part] of parts.entries()) {
    current = join(current, part)
    const last = index === parts.length - 1
    let entry
    try { entry = await lstat(current) } catch (error) {
      if (error.code === 'ENOENT' && last && missing) return { path: current, exists: false }
      throw error
    }
    if (entry.isSymbolicLink()) throw new ProjectFileError('LOCAL_LINK_UNSUPPORTED')
    const actual = await realpath(current)
    const walk = relative(root, actual)
    if (walk === '..' || walk.startsWith('..' + sep) || isAbsolute(walk)) {
      throw new ProjectFileError('LOCAL_PATH_OUTSIDE_PROJECT')
    }
    current = actual
    if (!last && !entry.isDirectory()) throw new ProjectFileError('LOCAL_DIRECTORY_REQUIRED')
    if (last && kind && !(kind === 'file' ? entry.isFile() : entry.isDirectory())) {
      throw new ProjectFileError(kind === 'file' ? 'LOCAL_FILE_REQUIRED' : 'LOCAL_DIRECTORY_REQUIRED')
    }
    if (last) return { path: current, exists: true, entry }
  }
  if (kind === 'file') throw new ProjectFileError('LOCAL_FILE_REQUIRED')
  return { path: root, exists: true }
}

export async function listProjectFiles(root, { path = '.', offset = 0, limit = 200 } = {}) {
  const location = await checkedProjectPath(root, path, { kind: 'directory' })
  const entries = await readdir(location.path, { withFileTypes: true })
  entries.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name))
  const { start, end, nextOffset } = page(entries.length, offset, limit)
  return {
    path: projectParts(path).join('/') || '.',
    entries: entries.slice(start, end).map((entry) => ({
      name: entry.name,
      kind: entry.isDirectory() ? 'directory' : entry.isFile() ? 'file' : entry.isSymbolicLink() ? 'link' : 'other',
    })),
    nextOffset,
  }
}

function projectParts(input) {
  if (input === '.') return []
  if (typeof input !== 'string' || !input || input.length > 4096 || /^[\\/]/.test(input)) {
    throw new ProjectFileError('LOCAL_PATH_OUTSIDE_PROJECT')
  }
  const parts = input.split(/[\\/]/)
  for (const part of parts) {
    if (!part || part === '.' || part === '..' ||
        /[<>:"|?*\x00-\x1f]|[. ]$/.test(part) ||
        /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i.test(part)) {
      throw new ProjectFileError('LOCAL_PATH_OUTSIDE_PROJECT')
    }
  }
  return parts
}

export function page(length, offset = 0, limit = 200) {
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 500) {
    throw new ProjectFileError('INVALID_FILE_PAGE')
  }
  const end = Math.min(offset + limit, length)
  return { start: offset, end, nextOffset: end < length ? end : null }
}
