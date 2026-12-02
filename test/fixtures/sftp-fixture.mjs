import { randomUUID } from 'node:crypto'
import { posix } from 'node:path'
import ssh2 from 'ssh2'

const { STATUS_CODE: status, OPEN_MODE: mode } = ssh2.utils.sftp

export function createSftpFixture({ readDelay = 0 } = {}) {
  const nodes = new Map([['/', { directory: true }]])
  const normalize = (path) => posix.resolve('/', path)
  const attrs = (entry) => ({ mode: entry.directory ? 0o40755 : 0o100644, size: entry.data?.length ?? 0 })
  return {
    set(path, data, { pauseAtOffset } = {}) {
      nodes.set(normalize(path), { data: Buffer.from(data), pauseAtOffset })
    },
    attach(channel) {
      const handles = new Map()
      let ended = false
      channel.on('end', () => { ended = true })
      channel.on('close', () => { ended = true })
      const missing = (id) => channel.status(id, status.NO_SUCH_FILE)
      const failure = (id) => channel.status(id, status.FAILURE)
      const ok = (id) => channel.status(id, status.OK)
      const readAttributes = (id, entry) => entry ? channel.attrs(id, attrs(entry)) : missing(id)
      const allocate = (id, entry) => {
        const buffer = Buffer.from(randomUUID())
        handles.set(buffer.toString(), entry)
        channel.handle(id, buffer)
      }
      const byHandle = (handle) => handles.get(handle.toString())
      channel.on('REALPATH', (id, raw) => {
        const filename = normalize(raw)
        channel.name(id, [{ filename, longname: filename, attrs: {} }])
      })
      for (const event of ['STAT', 'LSTAT']) {
        channel.on(event, (id, raw) => readAttributes(id, nodes.get(normalize(raw))))
      }
      channel.on('FSTAT', (id, handle) => readAttributes(id, byHandle(handle)?.entry))
      channel.on('OPEN', (id, raw, flags) => {
        const path = normalize(raw)
        let entry = nodes.get(path)
        if (entry && flags & mode.EXCL || entry?.directory) return failure(id)
        if (!entry) {
          if (!(flags & mode.CREAT) || !nodes.get(posix.dirname(path))?.directory) return missing(id)
          entry = { data: Buffer.alloc(0) }
          nodes.set(path, entry)
        }
        if (flags & mode.TRUNC) entry.data = Buffer.alloc(0)
        allocate(id, { entry })
      })
      channel.on('READ', (id, handle, offset, length) => {
        const entry = byHandle(handle)?.entry
        const respond = () => {
          if (ended) return
          if (!entry) return failure(id)
          if (entry.pauseAtOffset !== undefined && offset >= entry.pauseAtOffset) return
          if (offset >= entry.data.length) channel.status(id, status.EOF)
          else channel.data(id, entry.data.subarray(offset, offset + length))
        }
        if (readDelay) setTimeout(respond, readDelay).unref()
        else respond()
      })
      channel.on('WRITE', (id, handle, offset, bytes) => {
        const entry = byHandle(handle)?.entry
        if (!entry) return failure(id)
        const data = Buffer.alloc(Math.max(entry.data.length, offset + bytes.length))
        entry.data.copy(data)
        bytes.copy(data, offset)
        entry.data = data
        ok(id)
      })
      channel.on('CLOSE', (id, handle) => handles.delete(handle.toString()) ? ok(id) : failure(id))
      channel.on('OPENDIR', (id, raw) => {
        const path = normalize(raw)
        if (!nodes.get(path)?.directory) return missing(id)
        allocate(id, { path })
      })
      channel.on('READDIR', (id, handle) => {
        const directory = byHandle(handle)
        if (!directory || directory.read) return channel.status(id, status.EOF)
        directory.read = true
        const children = [...nodes].filter(([path]) => path !== directory.path && posix.dirname(path) === directory.path)
        if (!children.length) return channel.status(id, status.EOF)
        channel.name(id, children.map(([path, entry]) =>
          ({ filename: posix.basename(path), longname: posix.basename(path), attrs: attrs(entry) })))
      })
      channel.on('MKDIR', (id, raw) => {
        const path = normalize(raw)
        if (nodes.has(path) || !nodes.get(posix.dirname(path))?.directory) return failure(id)
        nodes.set(path, { directory: true })
        ok(id)
      })
      channel.on('RENAME', (id, from, to) => {
        const source = normalize(from)
        const target = normalize(to)
        const entry = nodes.get(source)
        if (!entry) return missing(id)
        if (nodes.has(target) || !nodes.get(posix.dirname(target))?.directory) return failure(id)
        nodes.set(target, entry)
        nodes.delete(source)
        ok(id)
      })
      for (const event of ['REMOVE', 'RMDIR']) {
        channel.on(event, (id, raw) => {
          const path = normalize(raw)
          const entry = nodes.get(path)
          if (!entry) return missing(id)
          if (Boolean(entry.directory) !== (event === 'RMDIR') ||
              [...nodes.keys()].some((child) => child !== path && posix.dirname(child) === path)) return failure(id)
          nodes.delete(path)
          ok(id)
        })
      }
    },
  }
}
