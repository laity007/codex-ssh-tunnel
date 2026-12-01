window.createSftpPanel = function createSftpPanel(call, showTerminal) {
  const t = window.sshWorkbenchLocale.translate
  const element = (name) => document.getElementById(name)
  const files = element('files')
  const terminalTab = element('show-terminal')
  const filesTab = element('show-files')
  const status = element('files-status')
  const upload = element('upload-file')
  const download = element('download-file')
  const preview = element('remote-preview')
  const rename = element('remote-rename')
  const remove = element('remote-delete')
  const cancel = element('cancel-transfer')
  const dialog = element('file-dialog')
  const panes = ['local', 'remote'].map((side) => ({
    side, path: '.', offset: null, current: undefined, sequence: 0,
    go: element(side + '-go'), input: element(side + '-path'), list: element(side + '-list'),
    up: element(side + '-up'), more: element(side + '-more'),
  }))
  const [local, remote] = panes
  let sessionId
  let job
  let timer
  let starting = false
  let dragged

  const setStatus = (value) => { status.textContent = t(value) }
  const report = (error) => setStatus(error.message || String(error))
  function setTools() {
    const busy = Boolean(job || starting)
    upload.disabled = !sessionId || busy || local.current?.kind !== 'file'
    download.disabled = !sessionId || busy || remote.current?.kind !== 'file'
    preview.disabled = !sessionId || remote.current?.kind !== 'file'
    rename.disabled = !sessionId || !remote.current
    remove.disabled = !sessionId || !remote.current
    cancel.disabled = !job || job.cancelling
  }

  async function browse(pane, path, append = false) {
    const sequence = ++pane.sequence
    const id = sessionId
    const offset = append ? pane.offset : 0
    if (!id || offset === null) return
    if (!append) {
      pane.current = undefined
      setTools()
    }
    try {
      const result = pane.side === 'local'
        ? await call('list_project_files', { path, offset })
        : await call('sftp_list', { sessionId: id, remotePath: path, offset })
      if (sequence !== pane.sequence || id !== sessionId) return
      pane.input.value = pane.path = result.path
      pane.offset = result.nextOffset
      pane.up.disabled = pane.path === '.' || pane.path === '/'
      if (!append) pane.list.replaceChildren()
      for (const entry of result.entries) {
        const button = document.createElement('button')
        button.type = 'button'
        button.textContent = (entry.kind === 'directory' ? '▸ ' : '') + entry.name
        button.setAttribute('aria-pressed', 'false')
        button.draggable = entry.kind === 'file'
        button.addEventListener('dragstart', (event) => {
          if (!button.draggable) return
          dragged = { pane, entry, path: pane.path, session: sessionId }
          event.dataTransfer.effectAllowed = 'copy'
          event.dataTransfer.setData('text/plain', entry.name)
        })
        button.addEventListener('dragend', () => { dragged = undefined })
        button.addEventListener('click', () => {
          pane.list.querySelector('[aria-pressed="true"]')?.setAttribute('aria-pressed', 'false')
          button.setAttribute('aria-pressed', 'true')
          pane.current = entry
          setTools()
        })
        if (entry.kind === 'directory') {
          button.addEventListener('dblclick', () => void browse(pane, joined(pane.path, entry.name)))
          button.addEventListener('keydown', (event) => {
            if (event.key === 'ArrowRight') {
              event.preventDefault()
              void browse(pane, joined(pane.path, entry.name))
            }
          })
        }
        pane.list.append(button)
      }
      pane.more.hidden = pane.offset === null
    } catch (error) {
      if (sequence === pane.sequence && id === sessionId) report(error)
    }
  }

  function joined(path, name) {
    if (path === '.') return name
    return path.endsWith('/') ? path + name : path + '/' + name
  }

  for (const pane of panes) {
    pane.go.addEventListener('click', () => void browse(pane, pane.input.value))
    pane.input.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return
      event.preventDefault()
      void browse(pane, pane.input.value)
    })
    pane.up.addEventListener('click', () => {
      const cut = pane.path.lastIndexOf('/')
      void browse(pane, cut === 0 ? '/' : cut < 0 ? '.' : pane.path.slice(0, cut))
    })
    pane.more.addEventListener('click', () => void browse(pane, pane.path, true))
    const canDrop = () => dragged && dragged.pane !== pane && dragged.session === sessionId && !job && !starting
    pane.list.addEventListener('dragover', (event) => {
      if (!canDrop()) return
      event.preventDefault()
      event.dataTransfer.dropEffect = 'copy'
    })
    pane.list.addEventListener('drop', (event) => {
      if (!canDrop()) return
      event.preventDefault()
      const source = dragged
      dragged = undefined
      void transfer(source.pane.side === 'local' ? 'upload' : 'download', source)
    })
  }

  function show(showFiles) {
    files.hidden = !showFiles
    element('terminal').hidden = showFiles
    terminalTab.setAttribute('aria-pressed', String(!showFiles))
    filesTab.setAttribute('aria-pressed', String(showFiles))
    if (showFiles) {
      void browse(local, local.path)
      void browse(remote, remote.path)
    } else showTerminal()
  }
  terminalTab.addEventListener('click', () => show(false))
  filesTab.addEventListener('click', () => show(true))

  const closeDialog = element('file-dialog-cancel')
  const dialogInput = element('file-dialog-name')
  const confirmDialog = element('file-dialog-confirm')
  closeDialog.addEventListener('click', () => dialog.close('cancel'))
  function acceptDialog() {
    if (dialogInput.reportValidity()) dialog.close('confirm')
  }
  confirmDialog.addEventListener('click', acceptDialog)
  dialogInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') acceptDialog()
  })

  function confirm(message, { initial, content } = {}) {
    if (dialog.open) return Promise.resolve(null)
    const pre = element('file-dialog-preview')
    dialog.returnValue = ''
    element('file-dialog-text').textContent = message
    dialogInput.value = initial ?? ''
    dialogInput.required = initial !== undefined
    element('file-dialog-name-label').hidden = initial === undefined
    pre.hidden = content === undefined
    pre.textContent = content ?? ''
    confirmDialog.hidden = content !== undefined
    return new Promise((resolve) => {
      dialog.addEventListener('close', () => {
        resolve(dialog.returnValue === 'confirm' ? dialogInput.value : null)
      }, { once: true })
      dialog.showModal()
      if (initial !== undefined) dialogInput.focus()
      else closeDialog.focus()
    })
  }

  async function transfer(direction, source) {
    const id = sessionId
    const from = direction === 'upload' ? local : remote
    const to = direction === 'upload' ? remote : local
    const entry = source?.entry ?? from.current
    if (!id || job || starting || entry?.kind !== 'file') return
    const name = entry.name
    const sourcePath = joined(source?.path ?? from.path, name)
    const targetPath = joined(to.path, name)
    starting = true
    setTools()
    try {
      const action = await confirm(t(direction === 'upload' ? 'Upload to {0}?' : 'Download to {0}?', targetPath))
      if (action === null || id !== sessionId) return
      const options = { sessionId: id, direction,
        localPath: direction === 'upload' ? sourcePath : targetPath,
        remotePath: direction === 'upload' ? targetPath : sourcePath }
      // Default to exclusive creation; a deliberate second confirmation enables replacement.
      const existing = Array.from(to.list.children).some((button) => button.textContent === name)
      if (existing) {
        if ((await confirm(t('Replace {0}?', targetPath))) === null || id !== sessionId) return
        options.overwrite = true
      }
      const created = await call('start_file_transfer', options)
      job = { id: created.id, session: id, target: to }
      void poll(job)
    } catch (error) { report(error) } finally { starting = false; setTools() }
  }

  async function poll(current) {
    try {
      const result = await call('file_transfer_status', { transferId: current.id })
      if (job !== current) return
      const suffix = result.remoteMayContainPartial ? ' · ' + t('The remote destination may contain partial data.') : ''
      setStatus(t(result.code ?? result.state) + ' · ' + t('{0} bytes', result.bytes.toLocaleString()) + suffix)
      if (result.state === 'running' || result.state === 'cancelling') {
        timer = setTimeout(() => void poll(current), 250)
        return
      }
      job = undefined
      setTools()
      if (current.session === sessionId) void browse(current.target, current.target.path)
    } catch (error) {
      if (job !== current) return
      if (error.message === 'SFTP_TRANSFER_NOT_FOUND') {
        job = undefined
        setTools()
        setStatus('The file transfer is no longer available. Refresh the destination before retrying.')
        return
      }
      report(error)
      timer = setTimeout(() => void poll(current), 1200)
    }
  }

  upload.addEventListener('click', () => void transfer('upload'))
  download.addEventListener('click', () => void transfer('download'))
  cancel.addEventListener('click', async () => {
    const current = job
    if (!current) return
    current.cancelling = true
    setTools()
    try { await call('cancel_file_transfer', { transferId: current.id }) }
    catch (error) { current.cancelling = false; report(error); setTools() }
  })

  async function remoteAction(action) {
    const id = sessionId
    const entry = remote.current
    if (!id || action !== 'mkdir' && !entry) return
    try {
      const path = entry && joined(remote.path, entry.name)
      if (action === 'preview') {
        const result = await call('sftp_read_text', { sessionId: id, remotePath: path })
        if (id === sessionId) await confirm(path + (result.truncated ? ' · ' + t('Preview truncated') : ''), { content: result.text })
        return
      }
      if (action === 'delete') {
        if ((await confirm(t('Delete {0}?', path))) === null || id !== sessionId) return
        await call('sftp_delete', { sessionId: id, remotePath: path })
      } else {
        const name = await confirm(action === 'mkdir' ? t('Create a remote folder') : t('Rename {0}', path),
          { initial: action === 'mkdir' ? '' : entry.name })
        if (name === null || id !== sessionId) return
        if (!name || name === '.' || name === '..' || /[/\\\0]/.test(name)) throw new Error('Enter a single file or folder name.')
        const target = joined(remote.path, name)
        if (action === 'mkdir') await call('sftp_mkdir', { sessionId: id, remotePath: target })
        else await call('sftp_rename', { sessionId: id, remotePath: path, newPath: target })
      }
      if (id === sessionId) void browse(remote, remote.path)
    } catch (error) { report(error) }
  }

  for (const action of ['preview', 'new', 'rename', 'delete']) {
    element('remote-' + action).addEventListener('click', () => void remoteAction(action === 'new' ? 'mkdir' : action))
  }
  window.addEventListener('pagehide', () => clearTimeout(timer), { once: true })
  return {
    session(id) {
      if (sessionId === id) return
      sessionId = id
      filesTab.disabled = !id
      for (const pane of panes) {
        pane.path = pane.input.value = '.'
        pane.current = undefined
        pane.list.replaceChildren()
      }
      setTools()
      if (!id) show(false)
      else if (!files.hidden) show(true)
    },
  }
}
