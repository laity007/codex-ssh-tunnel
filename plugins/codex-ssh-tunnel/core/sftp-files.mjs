import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { link, open, rename, unlink } from 'node:fs/promises'
import { dirname, join, posix } from 'node:path'
import { checkedProjectPath, page, ProjectFileError } from './project-files.mjs'

const missingRemote = 2
const maxText = 128 * 1024
const noFollow = constants.O_NOFOLLOW ?? 0

export class TransferError extends Error {
  constructor(code, transferredBytes, remoteMayContainPartial) {
    super(code)
    this.code = code
    this.transfer = { transferredBytes, remoteMayContainPartial }
  }
}

export async function performSftp(method, args, { sftp, root, signal, recheck, progress = () => {}, hostId, claimDestination }) {
  const remote = remotePath(args.remotePath ?? '.')
  const call = (name, ...parameters) => invoke(sftp, signal, name, ...parameters)
  try {
    switch (method) {
      case 'sftp_list': {
        const path = await call('realpath', remote)
        const listing = (await call('readdir', path)).filter(({ filename }) => filename !== '.' && filename !== '..')
        listing.sort((a, b) => Number(b.attrs.isDirectory()) - Number(a.attrs.isDirectory()) ||
          a.filename.localeCompare(b.filename))
        const { start, end, nextOffset } = page(listing.length, args.offset, args.limit)
        return { path, entries: listing.slice(start, end).map(({ filename, attrs }) =>
          ({ name: filename, ...attributes(attrs) })), nextOffset }
      }
      case 'sftp_stat':
        return { path: remote, ...attributes(await call('lstat', remote)) }
      case 'sftp_read_text':
        return await readText(sftp, remote, args.maxBytes ?? maxText, signal)
      case 'sftp_write_text': {
        const input = Buffer.from(args.text, 'utf8')
        if (input.length > maxText) throw new ProjectFileError('SFTP_TEXT_TOO_LARGE')
        await recheck()
        await call('writeFile', remote, input, { flag: args.overwrite ? 'w' : 'wx' })
        return { bytes: input.length }
      }
      case 'sftp_mkdir':
        await recheck()
        await call('mkdir', remote)
        return { created: true }
      case 'sftp_rename': {
        const target = remotePath(args.newPath)
        if (!args.overwrite) await requireRemoteMissing(call, target)
        await recheck()
        await call(args.overwrite ? 'ext_openssh_rename' : 'rename', remote, target)
        return { renamed: true }
      }
      case 'sftp_delete': {
        const entry = await call('lstat', remote)
        await recheck()
        await call(entry.isDirectory() ? 'rmdir' : 'unlink', remote)
        return { deleted: true }
      }
      case 'sftp_upload': {
        const parent = await call('realpath', posix.dirname(remote))
        const release = claimDestination('remote:' + hostId + ':' + posix.join(parent, posix.basename(remote)))
        try { return await upload(sftp, root, args, remote, signal, recheck, progress) }
        finally { release() }
      }
      case 'sftp_download': {
        const target = await checkedProjectPath(root, args.localPath, { missing: true, kind: 'file' })
        const key = process.platform === 'win32' ? target.path.toLowerCase() : target.path
        const release = claimDestination('local:' + key)
        try { return await download(sftp, root, args, remote, signal, recheck, progress, target) }
        finally { release() }
      }
      default:
        throw new ProjectFileError('BROKER_UNKNOWN_OPERATION')
    }
  } catch (error) {
    if (error instanceof TransferError || error instanceof ProjectFileError) throw error
    throw new ProjectFileError(fileErrorCode(error, signal))
  }
}

async function upload(sftp, root, args, remote, signal, recheck, progress) {
  const local = await checkedProjectPath(root, args.localPath, { kind: 'file' })
  const handle = await open(local.path, constants.O_RDONLY | noFollow)
  let bytes = 0
  let destination
  try {
    await recheck()
    const current = await checkedProjectPath(root, args.localPath, { kind: 'file' })
    const stat = await handle.stat()
    if (current.entry.ino !== stat.ino || current.entry.dev !== stat.dev) {
      throw new ProjectFileError('LOCAL_PATH_CHANGED')
    }
    destination = await invoke(sftp, signal, 'open', remote, args.overwrite ? 'w' : 'wx')
    for await (const chunk of readChunks(handle, signal)) {
      await invoke(sftp, signal, 'write', destination, chunk, 0, chunk.length, bytes)
      bytes += chunk.length
      progress(bytes)
    }
    await invoke(sftp, signal, 'close', destination)
    await recheck()
    return { bytes }
  } catch (error) {
    throw new TransferError(fileErrorCode(error, signal), bytes, Boolean(destination))
  } finally {
    await handle.close()
  }
}

async function download(sftp, root, args, remote, signal, recheck, progress, target) {
  if (target.exists && !args.overwrite) throw new ProjectFileError('LOCAL_TARGET_EXISTS')
  const temporary = join(dirname(target.path), '.codex-ssh-' + randomUUID() + '.part')
  let bytes = 0
  let created = false
  try {
    const file = await open(temporary, 'wx', 0o600)
    created = true
    try {
      for await (const chunk of remoteChunks(sftp, remote, signal)) {
        for (let offset = 0; offset < chunk.length;) {
          signal.throwIfAborted()
          const { bytesWritten } = await file.write(chunk, offset, chunk.length - offset)
          if (!bytesWritten) throw new ProjectFileError('LOCAL_WRITE_FAILED')
          offset += bytesWritten
          bytes += bytesWritten
        }
        progress(bytes)
      }
      await file.sync()
    } finally { await file.close() }
    const current = await checkedProjectPath(root, args.localPath, { missing: true, kind: 'file' })
    if (current.path !== target.path) throw new ProjectFileError('LOCAL_PATH_CHANGED')
    await recheck()
    if (args.overwrite) {
      await rename(temporary, current.path)
      created = false
    } else {
      await link(temporary, current.path)
    }
    return { bytes }
  } catch (error) {
    throw new TransferError(fileErrorCode(error, signal), bytes, false)
  } finally {
    if (created) await unlink(temporary).catch((error) => {
      if (error.code !== 'ENOENT') throw error
    })
  }
}

async function* readChunks(file, signal) {
  for (;;) {
    signal.throwIfAborted()
    const chunk = Buffer.allocUnsafe(64 * 1024)
    const { bytesRead } = await file.read(chunk, 0, chunk.length, null)
    if (!bytesRead) return
    yield chunk.subarray(0, bytesRead)
  }
}

async function* remoteChunks(sftp, path, signal, limit = Infinity) {
  const handle = await invoke(sftp, signal, 'open', path, 'r')
  let offset = 0
  try {
    while (offset < limit) {
      const chunk = Buffer.allocUnsafe(Math.min(32 * 1024, limit - offset))
      const count = await invoke(sftp, signal, 'read', handle, chunk, 0, chunk.length, offset)
      if (!count) return
      offset += count
      yield chunk.subarray(0, count)
    }
  } finally {
    if (!signal.aborted) await invoke(sftp, signal, 'close', handle)
  }
}

async function readText(sftp, remote, limit, signal) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > maxText) {
    throw new ProjectFileError('INVALID_SFTP_TEXT_LIMIT')
  }
  const chunks = []
  for await (const chunk of remoteChunks(sftp, remote, signal, limit + 1)) chunks.push(chunk)
  signal.throwIfAborted()
  const data = Buffer.concat(chunks)
  const displayed = data.subarray(0, limit)
  const decoder = new TextDecoder('utf-8')
  return { text: decoder.decode(displayed, { stream: data.length > limit }), bytes: displayed.length,
    truncated: data.length > limit }
}

function attributes(attrs) {
  return {
    kind: attrs.isDirectory() ? 'directory' : attrs.isFile() ? 'file' : attrs.isSymbolicLink() ? 'link' : 'other',
    size: attrs.size ?? null,
    modifiedAt: Number.isFinite(attrs.mtime) ? attrs.mtime * 1000 : null,
  }
}

function remotePath(value) {
  if (typeof value !== 'string' || !value || value.includes('\0') || Buffer.byteLength(value) > 4096) {
    throw new ProjectFileError('INVALID_SFTP_PATH')
  }
  // Preserve server-side symlink semantics instead of collapsing '..' locally.
  return value === '/' ? value : value.replace(/\/+$/, '') || posix.sep
}

async function requireRemoteMissing(call, path) {
  try { await call('lstat', path) } catch (error) {
    if (error.code === missingRemote) return
    throw error
  }
  throw new ProjectFileError('SFTP_TARGET_EXISTS')
}

function invoke(sftp, signal, method, ...args) {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const abort = () => {
      signal.removeEventListener('abort', abort)
      reject(signal.reason)
    }
    signal.addEventListener('abort', abort, { once: true })
    const complete = (error, value) => {
      signal.removeEventListener('abort', abort)
      if (error) reject(error)
      else resolve(value)
    }
    try { sftp[method](...args, complete) } catch (error) { complete(error) }
  })
}

function fileErrorCode(error, signal) {
  if (signal.aborted) return signal.reason?.code ?? 'SFTP_CANCELLED'
  return ({
    2: 'SFTP_NOT_FOUND', 3: 'SFTP_PERMISSION_DENIED', 8: 'SFTP_UNSUPPORTED',
    ENOENT: 'LOCAL_FILE_NOT_FOUND', EACCES: 'LOCAL_PERMISSION_DENIED', EEXIST: 'LOCAL_TARGET_EXISTS',
  })[error?.code] ?? (/^[A-Z][A-Z0-9_]{3,60}$/.test(error?.code ?? '') ? error.code : 'SFTP_FAILED')
}
