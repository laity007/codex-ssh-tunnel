import { randomUUID } from 'node:crypto'
import { ProjectFileError } from './project-files.mjs'

export class FileTransfers {
  #jobs = new Map()

  begin(root, execute) {
    for (const [id, job] of this.#jobs) {
      if (job.finishedAt && Date.now() - job.finishedAt > 300000) this.#jobs.delete(id)
    }
    if (this.#jobs.size >= 128) throw new ProjectFileError('SFTP_TRANSFER_LIMIT')
    const id = randomUUID()
    const job = { id, root, state: 'running', bytes: 0, controller: new AbortController() }
    this.#jobs.set(id, job)
    void (async () => {
      try {
        const result = await execute(job.controller.signal, (bytes) => { job.bytes = bytes })
        job.state = 'completed'
        job.bytes = result.bytes
      } catch (error) {
        job.state = job.controller.signal.aborted ? 'cancelled' : 'failed'
        job.code = error?.code ?? 'SFTP_FAILED'
        job.remoteMayContainPartial = Boolean(error?.transfer?.remoteMayContainPartial)
      } finally { job.finishedAt = Date.now() }
    })()
    return snapshot(job)
  }

  status(root, id) {
    return snapshot(this.#find(root, id))
  }

  list(root) {
    const items = []
    for (const job of this.#jobs.values()) {
      if (job.root === root) items.push(snapshot(job))
    }
    return items
  }

  cancel(root, id) {
    const job = this.#find(root, id)
    if (job.state === 'running') {
      job.state = 'cancelling'
      job.controller.abort(new ProjectFileError('SFTP_CANCELLED'))
    }
    return snapshot(job)
  }

  #find(root, id) {
    const job = this.#jobs.get(id)
    if (!job || job.root !== root) throw new ProjectFileError('SFTP_TRANSFER_NOT_FOUND')
    return job
  }
}

function snapshot({ id, state, bytes, code, remoteMayContainPartial }) {
  return { id, state, bytes, code, remoteMayContainPartial }
}
