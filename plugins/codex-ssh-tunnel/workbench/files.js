window.createSftpPanel = function createSftpPanel(call, { onShowTerminal, onOpenSftpSession, onSessionInvalid } = {}) {
  const t = window.sshWorkbenchLocale.translate
  const el = (id) => document.getElementById(id)

  const files = el('files')
  const filesGate = el('files-disabled-gate')
  const filesWorkspace = el('files-workspace')
  const openSftpBtn = el('open-sftp-session')
  const terminalTab = el('show-terminal')
  const filesTab = el('show-files')
  const status = el('files-status')
  const upload = el('upload-file')
  const download = el('download-file')
  const preview = el('remote-preview')
  const mkdirBtn = el('remote-new')
  const rename = el('remote-rename')
  const remove = el('remote-delete')
  const cancel = el('cancel-transfer')
  const dialog = el('file-dialog')
  const paneSwitchLocal = el('pane-switch-local')
  const paneSwitchRemote = el('pane-switch-remote')
  const filePanesEl = el('file-panes')

  const panes = ['local', 'remote'].map((side) => ({
    side,
    path: '.',
    offset: null,
    current: undefined,
    sequence: 0,
    loadedOnce: false,
    article: el(side + '-pane'),
    go: el(side + '-go'),
    input: el(side + '-path'),
    list: el(side + '-list'),
    up: el(side + '-up'),
    more: el(side + '-more'),
  }))
  const [local, remote] = panes

  let session = null
  let projectEpoch = 0
  let activeView = 'terminal'
  let job = null
  let timer = null
  let starting = false
  let dragged = null
  let mobilePane = 'local'

  const stateIcons = {
    running: '⟳ ',
    cancelling: '⟳ ',
    completed: '✓ ',
    cancelled: '⊘ ',
    failed: '⚠ ',
    error: '⚠ ',
  }
  const setStatus = (value, badge = '') => {
    const icon = stateIcons[badge] || ''
    status.textContent = value ? icon + t(value) : ''
    status.dataset.state = badge
  }
  const report = (error) => {
    const code = error?.code || error?.message || String(error)
    setStatus(t(code), 'error')
    if (code === 'HOST_NOT_AUTHORIZED' || code === 'SSH_SESSION_NOT_FOUND' || code === 'HOST_PROJECT_CHANGED') {
      onSessionInvalid?.(code)
    }
  }

  function setMobilePane(side) {
    mobilePane = side === 'remote' ? 'remote' : 'local'
    paneSwitchLocal?.setAttribute('aria-pressed', String(mobilePane === 'local'))
    paneSwitchRemote?.setAttribute('aria-pressed', String(mobilePane === 'remote'))
    if (filePanesEl) filePanesEl.dataset.mobilePane = mobilePane
  }

  paneSwitchLocal?.addEventListener('click', () => setMobilePane('local'))
  paneSwitchRemote?.addEventListener('click', () => setMobilePane('remote'))
  setMobilePane('local')

  function setTools() {
    const sftpOk = Boolean(session?.id && session?.sftp)
    const busy = Boolean(job || starting)
    upload.disabled = !sftpOk || busy || local.current?.kind !== 'file'
    download.disabled = !sftpOk || busy || remote.current?.kind !== 'file'
    preview.disabled = !sftpOk || remote.current?.kind !== 'file'
    mkdirBtn.disabled = !sftpOk
    rename.disabled = !sftpOk || !remote.current
    remove.disabled = !sftpOk || !remote.current
    cancel.disabled = !job || job.cancelling
  }

  async function browse(pane, path, append = false) {
    const id = session?.id
    const epoch = projectEpoch
    const sequence = ++pane.sequence
    const offset = append ? pane.offset : 0
    if (!id || !session?.sftp || offset === null) return
    if (!append) {
      pane.current = undefined
      setTools()
    }
    try {
      const result = pane.side === 'local'
        ? await call('list_project_files', { path: path || '.', offset })
        : await call('sftp_list', { sessionId: id, remotePath: path || '.', offset })
      if (epoch !== projectEpoch || sequence !== pane.sequence || id !== session?.id) return
      pane.input.value = pane.path = result.path
      pane.offset = result.nextOffset
      pane.loadedOnce = true
      pane.up.disabled = pane.path === '.' || pane.path === '/'
      if (!append) pane.list.replaceChildren()
      for (const entry of result.entries) {
        const button = document.createElement('button')
        button.type = 'button'
        button.dataset.entryName = entry.name
        button.textContent = (entry.kind === 'directory' ? '▸ ' : '') + entry.name
        button.setAttribute('aria-pressed', 'false')
        button.draggable = entry.kind === 'file'
        button.addEventListener('dragstart', (event) => {
          if (!button.draggable) return
          dragged = { pane, entry, path: pane.path, session: id, epoch }
          event.dataTransfer.effectAllowed = 'copy'
          event.dataTransfer.setData('text/plain', entry.name)
        })
        button.addEventListener('dragend', () => { dragged = null })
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
      if (epoch === projectEpoch && sequence === pane.sequence && id === session?.id) report(error)
    }
  }

  function joined(path, name) {
    if (path === '.') return name
    return path.endsWith('/') ? path + name : path + '/' + name
  }

  for (const pane of panes) {
    pane.go.addEventListener('click', () => void browse(pane, pane.input.value))
    pane.input.addEventListener('keydown', (event) => {
      if (event.isComposing || event.keyCode === 229 || event.key !== 'Enter') return
      event.preventDefault()
      void browse(pane, pane.input.value)
    })
    pane.up.addEventListener('click', () => {
      const cut = pane.path.lastIndexOf('/')
      void browse(pane, cut === 0 ? '/' : cut < 0 ? '.' : pane.path.slice(0, cut))
    })
    pane.more.addEventListener('click', () => void browse(pane, pane.path, true))
    const canDrop = () => dragged && dragged.pane !== pane && dragged.session === session?.id &&
      dragged.epoch === projectEpoch && !job && !starting
    pane.list.addEventListener('dragover', (event) => {
      if (!canDrop()) return
      event.preventDefault()
      event.dataTransfer.dropEffect = 'copy'
    })
    pane.list.addEventListener('drop', (event) => {
      if (!canDrop()) return
      event.preventDefault()
      const source = dragged
      dragged = null
      void transfer(source.pane.side === 'local' ? 'upload' : 'download', source)
    })
  }

  function renderViewVisibility() {
    const showFiles = activeView === 'files' && Boolean(session?.id)
    files.hidden = !showFiles
    el('terminal-panel').hidden = showFiles || !session?.id
    terminalTab.setAttribute('aria-pressed', String(!showFiles))
    filesTab.setAttribute('aria-pressed', String(showFiles))
    if (showFiles) {
      const sftpEnabled = Boolean(session?.sftp)
      filesGate.hidden = sftpEnabled
      filesWorkspace.hidden = !sftpEnabled
      if (sftpEnabled) {
        if (!local.loadedOnce) void browse(local, local.path)
        if (!remote.loadedOnce) void browse(remote, remote.path)
      }
    } else if (session?.id) {
      onShowTerminal?.()
    }
  }

  terminalTab.addEventListener('click', () => {
    activeView = 'terminal'
    renderViewVisibility()
  })
  filesTab.addEventListener('click', () => {
    activeView = 'files'
    renderViewVisibility()
  })
  openSftpBtn?.addEventListener('click', async () => {
    if (!session) return
    openSftpBtn.disabled = true
    try {
      await onOpenSftpSession?.(session)
    } finally {
      openSftpBtn.disabled = false
    }
  })

  const closeDialog = el('file-dialog-cancel')
  const dialogInput = el('file-dialog-name')
  const confirmDialog = el('file-dialog-confirm')
  closeDialog.addEventListener('click', () => dialog.close('cancel'))
  function acceptDialog() {
    if (dialogInput.reportValidity()) dialog.close('confirm')
  }
  confirmDialog.addEventListener('click', acceptDialog)
  dialogInput.addEventListener('keydown', (event) => {
    if (event.isComposing || event.keyCode === 229) return
    if (event.key === 'Enter') {
      event.preventDefault()
      acceptDialog()
    }
  })

  function confirm(message, { initial, content } = {}) {
    if (dialog.open) return Promise.resolve(null)
    const pre = el('file-dialog-preview')
    dialog.returnValue = ''
    el('file-dialog-text').textContent = message
    dialogInput.value = initial ?? ''
    dialogInput.required = initial !== undefined
    el('file-dialog-name-label').hidden = initial === undefined
    pre.hidden = content === undefined
    pre.textContent = content ?? ''
    confirmDialog.hidden = content !== undefined
    return new Promise((resolve) => {
      dialog.addEventListener('close', () => {
        resolve(dialog.returnValue === 'confirm' ? dialogInput.value : null)
      }, { once: true })
      dialog.showModal()
      if (initial !== undefined) dialogInput.focus()
      else if (!confirmDialog.hidden) confirmDialog.focus()
      else closeDialog.focus()
    })
  }

  async function transfer(direction, source) {
    const id = session?.id
    const epoch = projectEpoch
    const from = direction === 'upload' ? local : remote
    const to = direction === 'upload' ? remote : local
    const entry = source?.entry ?? from.current
    if (!id || !session?.sftp || job || starting || entry?.kind !== 'file') return
    const name = entry.name
    const sourcePath = joined(source?.path ?? from.path, name)
    const targetPath = joined(to.path, name)
    starting = true
    setTools()
    try {
      const promptMsg = direction === 'upload'
        ? t('Upload from project “{0}” to remote “{1}”?', sourcePath, targetPath)
        : t('Download from remote “{0}” to project “{1}”?', sourcePath, targetPath)
      const action = await confirm(promptMsg)
      if (action === null || epoch !== projectEpoch || id !== session?.id) return
      const options = {
        sessionId: id,
        direction,
        localPath: direction === 'upload' ? sourcePath : targetPath,
        remotePath: direction === 'upload' ? targetPath : sourcePath,
      }
      const existing = Array.from(to.list.children).some((button) => button.dataset.entryName === name)
      if (existing) {
        if ((await confirm(t('Replace existing file “{0}”?', targetPath))) === null ||
            epoch !== projectEpoch || id !== session?.id) return
        options.overwrite = true
      }
      const created = await call('start_file_transfer', options)
      if (epoch !== projectEpoch || id !== session?.id) return
      job = { id: created.id, session: id, target: to, epoch }
      setStatus(t('running') + ' · ' + t('{0} bytes', '0'), 'running')
      void poll(job)
    } catch (error) {
      if (epoch === projectEpoch) report(error)
    } finally {
      starting = false
      setTools()
    }
  }

  async function poll(current) {
    try {
      const result = await call('file_transfer_status', { transferId: current.id })
      if (job !== current || current.epoch !== projectEpoch) return
      const suffix = result.remoteMayContainPartial ? ' · ' + t('The remote destination may contain partial data.') : ''
      const label = result.code ? t(result.code) : t(result.state)
      setStatus(label + ' · ' + t('{0} bytes', result.bytes.toLocaleString()) + suffix, result.state)
      if (result.state === 'running' || result.state === 'cancelling') {
        timer = setTimeout(() => void poll(current), 250)
        return
      }
      job = null
      setTools()
      if (current.session === session?.id && current.epoch === projectEpoch) {
        void browse(current.target, current.target.path)
      }
    } catch (error) {
      if (job !== current || current.epoch !== projectEpoch) return
      const code = error.code || error.message
      if (code === 'SFTP_TRANSFER_NOT_FOUND' || code === 'HOST_PROJECT_CHANGED' || code === 'HOST_NOT_AUTHORIZED') {
        job = null
        setTools()
        setStatus('The file transfer is no longer available. Refresh the destination before retrying.', 'error')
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
    const id = session?.id
    const epoch = projectEpoch
    const entry = remote.current
    if (!id || !session?.sftp || (action !== 'mkdir' && !entry)) return
    try {
      const path = entry && joined(remote.path, entry.name)
      if (action === 'preview') {
        const result = await call('sftp_read_text', { sessionId: id, remotePath: path })
        if (epoch === projectEpoch && id === session?.id) {
          await confirm(path + (result.truncated ? ' · ' + t('Preview truncated') : ''), { content: result.text })
        }
        return
      }
      if (action === 'delete') {
        if ((await confirm(t('Delete {0}?', path))) === null || epoch !== projectEpoch || id !== session?.id) return
        await call('sftp_delete', { sessionId: id, remotePath: path })
      } else {
        const name = await confirm(action === 'mkdir' ? t('Create a remote folder') : t('Rename {0}', path),
          { initial: action === 'mkdir' ? '' : entry.name })
        if (name === null || epoch !== projectEpoch || id !== session?.id) return
        if (!name || name === '.' || name === '..' || /[/\\\0]/.test(name)) {
          throw new Error('Enter a single file or folder name.')
        }
        const target = joined(remote.path, name)
        if (action === 'mkdir') await call('sftp_mkdir', { sessionId: id, remotePath: target })
        else await call('sftp_rename', { sessionId: id, remotePath: path, newPath: target })
      }
      if (epoch === projectEpoch && id === session?.id) void browse(remote, remote.path)
    } catch (error) {
      if (epoch === projectEpoch) report(error)
    }
  }

  for (const action of ['preview', 'new', 'rename', 'delete']) {
    el('remote-' + action).addEventListener('click', () => void remoteAction(action === 'new' ? 'mkdir' : action))
  }
  window.addEventListener('pagehide', () => clearTimeout(timer), { once: true })

  return {
    setSession(nextSession) {
      const prevId = session?.id ?? ''
      const nextId = nextSession?.id ?? ''
      session = nextSession ? { ...nextSession } : null
      filesTab.disabled = !nextId
      if (prevId !== nextId) {
        clearTimeout(timer)
        job = null
        starting = false
        for (const pane of panes) {
          pane.sequence++
          pane.path = pane.input.value = '.'
          pane.offset = null
          pane.current = undefined
          pane.loadedOnce = false
          pane.list.replaceChildren()
          pane.more.hidden = true
        }
        setStatus('')
        if (!nextId) activeView = 'terminal'
      }
      setTools()
      renderViewVisibility()
    },
    setSubView(view) {
      activeView = view === 'files' ? 'files' : 'terminal'
      renderViewVisibility()
    },
    getSubView: () => activeView,
    clearProject(nextEpoch) {
      projectEpoch = nextEpoch
      clearTimeout(timer)
      if (dialog.open) dialog.close('cancel')
      session = null
      job = null
      starting = false
      dragged = null
      activeView = 'terminal'
      for (const pane of panes) {
        pane.sequence++
        pane.path = pane.input.value = '.'
        pane.offset = null
        pane.current = undefined
        pane.loadedOnce = false
        pane.list.replaceChildren()
        pane.more.hidden = true
      }
      filesTab.disabled = true
      setStatus('')
      setTools()
      renderViewVisibility()
    },
    rerenderLocale() {
      setTools()
      renderViewVisibility()
    },
  }
}
