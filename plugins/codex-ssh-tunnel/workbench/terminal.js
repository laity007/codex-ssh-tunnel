(() => {
  const { translate: t, setLanguage } = window.sshWorkbenchLocale
  const view = Object.fromEntries(
    ['hosts', 'sessions', 'connect', 'close', 'refresh', 'status', 'terminal', 'initialize-chat']
      .map((name) => [name, document.getElementById(name)]))
  const messages = {
    HOST_LIBRARY_UNAVAILABLE: 'Open the local SSH manager to save a host and grant this project access.',
    HOST_PROJECT_UNAVAILABLE: 'Open a saved local Codex project chat, then refresh.',
    HOST_CHAT_NOT_SAVED: 'This project chat has no saved message yet. Initialize it to find the authorized hosts.',
    HOST_THREAD_MISSING: 'Open SSH Workbench beside a local project chat.',
    HOST_KEY_UNCONFIRMED: 'Open the local SSH manager to verify the host fingerprint.',
    HOST_KEY_CHANGED: 'The host key changed. Review it in the local SSH manager.',
    HOST_NOT_AUTHORIZED: 'This project cannot access the selected host.',
    SSH_CONNECTION_REFUSED: 'Connection refused. Check that the SSH server is running on the selected port.',
    SSH_CONNECTION_TIMEOUT: 'The SSH connection timed out. Check the host address, port and network connection.',
    SSH_CONNECTION_FAILED: 'Could not connect to the SSH host. Check the address, port and network connection.',
    SSH_CONNECTION_CLOSED: 'The SSH connection closed before it was ready.',
    SSH_AUTHENTICATION_FAILED: 'SSH authentication failed. Check the username and credential in the local SSH manager.',
    SSH_IDENTITY_FILE_UNAVAILABLE: 'The SSH private key file could not be read. Check its path in the local SSH manager.',
    SECRET_UNAVAILABLE: 'Windows could not unlock the local SSH data. Try again in the account that saved it.',
    SSH_SESSION_NOT_FOUND: 'The session has closed or access changed.',
    SSH_TERMINAL_EXITED: 'The remote shell exited. Open another session to start a shell.',
    BROKER_STARTUP_FAILED: 'The local SSH service did not start. Check the plugin installation.',
  }
  const pending = new Map()
  let rpcId = 0
  let selected = null
  let pollTimer
  let resizeTimer
  let inputTail = Promise.resolve()
  let terminal
  let fit
  let filePanel
  let canSendMessage = false
  let initializingChat = false

  const send = (message) => window.parent.postMessage({ jsonrpc: '2.0', ...message }, '*')
  const setStatus = (message) => {
    const translated = t(message)
    if (view.status.textContent !== translated) view.status.textContent = translated
  }
  const showError = (error) => setStatus(messages[error.message] || error.message)

  window.addEventListener('message', ({ data, source }) => {
    if (source !== window.parent || data?.jsonrpc !== '2.0') return
    pending.get(data.id)?.(data)
  })

  function request(method, params, timeout = 45000) {
    const id = ++rpcId
    return new Promise((resolve, reject) => {
      const finish = (response) => {
        clearTimeout(watch)
        pending.delete(id)
        if (response?.error || !response) reject(new Error('The chat host did not complete the request.'))
        else resolve(response.result)
      }
      const watch = setTimeout(() => finish(), timeout)
      pending.set(id, finish)
      send({ id, method, params })
    })
  }

  async function call(name, args = {}) {
    const result = await request('tools/call', { name, arguments: args })
    if (result?.isError || !result?.structuredContent) {
      throw new Error(result?.structuredContent?.status || 'The SSH tool did not return data.')
    }
    return result.structuredContent
  }

  function renderOptions(select, items, label, placeholder) {
    const previous = select.value
    select.replaceChildren(new Option(t(placeholder), ''))
    for (const entry of items) select.add(new Option(label(entry), entry.id))
    if (items.some(({ id }) => id === previous)) select.value = previous
    select.disabled = items.length === 0
  }

  async function reload() {
    view.refresh.disabled = true
    try {
      const hostResult = await call('list_hosts')
      view['initialize-chat'].hidden = hostResult.status !== 'HOST_CHAT_NOT_SAVED'
      const project = document.getElementById('project-name')
      project.hidden = !hostResult.projectName
      project.textContent = hostResult.projectName ? t('Project: {0}', hostResult.projectName) : ''
      renderOptions(view.hosts, hostResult.hosts, (host) => host.name + ' · ' + host.host, 'Select a host')
      view.connect.disabled = !view.hosts.value
      if (hostResult.status !== 'OK') {
        selectSession('')
        renderOptions(view.sessions, [], () => '', 'Select a session')
        throw new Error(hostResult.status)
      }
      const listing = await call('list_sessions')
      renderOptions(view.sessions, listing.sessions, (a) => a.hostId.slice(0, 8) + ' · ' + t(a.state), 'Select a session')
      for (let i = 0; i < listing.sessions.length; i++) {
        const session = listing.sessions[i]
        const host = hostResult.hosts.find(({ id }) => id === session.hostId)
        if (host) view.sessions.options[i + 1].text = host.name + ' · ' + t(session.state)
      }
      if (selected && !listing.sessions.some(({ id }) => id === selected.id)) selectSession('')
      if (!selected) {
        setStatus(hostResult.hosts.length ? 'Select a host or an existing session.' : 'This project has no authorized hosts.')
      }
      return true
    } catch (error) {
      showError(error)
      return false
    } finally {
      view.refresh.disabled = false
    }
  }

  function selectSession(id) {
    clearTimeout(pollTimer)
    selected = id ? { id, cursor: 0, generation: undefined } : null
    view.close.disabled = !selected
    filePanel?.session(selected?.id)
    terminal.reset()
    terminal.options.disableStdin = !selected
    terminal.options.cursorBlink = Boolean(selected)
    if (selected) {
      fit.fit()
      terminal.focus()
      updateSize()
      void readOutput(selected)
    }
  }

  async function readOutput(current) {
    if (selected !== current) return
    try {
      const result = await call('read_session', {
        sessionId: current.id, cursor: current.cursor, generation: current.generation, maxBytes: 64 * 1024,
      })
      if (selected !== current) return
      if (result.reset) {
        terminal.reset()
        terminal.write(t('[Reconnected. A new shell has started.]') + '\r\n')
      }
      if (result.dropped) terminal.write(t('[Older terminal output was discarded.]') + '\r\n')
      if (result.text) terminal.write(result.text)
      current.cursor = result.cursor
      current.generation = result.generation
      setStatus(result.terminal === 'exited' ? 'Remote shell exited.' :
        ({ connected: 'Connected', reconnecting: 'Reconnecting…', disconnected: 'Disconnected' }[result.state] || result.state))
      if (result.state === 'disconnected' || result.terminal === 'exited') return
      pollTimer = setTimeout(() => void readOutput(current), result.hasMore ? 0 : 200)
    } catch (error) {
      if (selected !== current) return
      showError(error)
      if (error.message === 'SSH_SESSION_NOT_FOUND' || error.message === 'HOST_NOT_AUTHORIZED') selectSession('')
      else pollTimer = setTimeout(() => void readOutput(current), 800)
    }
  }

  function updateSize() {
    clearTimeout(resizeTimer)
    resizeTimer = setTimeout(() => {
      fit.fit()
      if (!selected) return
      const { id } = selected
      const { cols, rows } = terminal
      if (cols < 1 || rows < 1) return
      const dimensions = cols + 'x' + rows
      if (selected.dimensions === dimensions) return
      selected.dimensions = dimensions
      call('resize_session', { sessionId: id, cols, rows }).catch((error) => {
        if (selected?.id !== id) return
        selected.dimensions = undefined
        if (error.message !== 'SSH_RECONNECTING') showError(error)
      })
    }, 150)
  }

  view.hosts.addEventListener('change', () => { view.connect.disabled = !view.hosts.value })
  view.sessions.addEventListener('change', () => selectSession(view.sessions.value))
  view.refresh.addEventListener('click', () => void reload())
  view['initialize-chat'].addEventListener('click', async () => {
    if (initializingChat) return
    if (!canSendMessage) {
      setStatus('Send “List this project’s authorized SSH hosts” in this chat, then refresh the workbench.')
      return
    }
    initializingChat = true
    view['initialize-chat'].disabled = true
    try {
      const result = await request('ui/message', {
        role: 'user',
        content: [{ type: 'text', text: t('List this project’s authorized SSH hosts.') }],
      }, 5000)
      if (result?.isError) throw new Error('Chat initialization was rejected')
      for (let attempt = 0; attempt < 8; attempt++) {
        if (await reload()) return
        await new Promise((resolve) => setTimeout(resolve, 1000))
      }
      setStatus('The message was sent. Refresh when it appears in the chat.')
    } catch {
      setStatus('Send “List this project’s authorized SSH hosts” in this chat, then refresh the workbench.')
    } finally {
      initializingChat = false
      view['initialize-chat'].disabled = false
    }
  })
  window.addEventListener('ssh-language-change', () => { if (terminal) void reload() })
  view.connect.addEventListener('click', async () => {
    view.connect.disabled = true
    setStatus('Connecting…')
    try {
      const result = await call('create_session', { hostId: view.hosts.value })
      selectSession(result.id)
      await reload()
      view.sessions.value = result.id
    } catch (error) {
      showError(error)
    } finally {
      view.connect.disabled = !view.hosts.value
    }
  })
  view.close.addEventListener('click', async () => {
    if (!selected) return
    try {
      await call('close_session', { sessionId: selected.id })
      selectSession('')
      await reload()
    } catch (error) {
      showError(error)
    }
  })

  async function initialize() {
    try {
      const handshake = await request('ui/initialize', {
        appInfo: { name: 'SSH Workbench', version: document.querySelector('main').dataset.version },
        appCapabilities: {}, protocolVersion: '2026-01-26',
      })
      canSendMessage = Boolean(handshake?.hostCapabilities?.message?.text)
      setLanguage(handshake?.hostContext?.locale ?? navigator.language)
      send({ method: 'ui/notifications/initialized' })
      terminal = new window.Terminal({
        disableStdin: true, cursorBlink: false, fontFamily: 'Consolas, monospace', fontSize: 13, scrollback: 2000,
        theme: { background: '#10151e', foreground: '#e7edf5', cursor: '#61ccbe' },
        allowProposedApi: false,
      })
      fit = new window.FitAddon.FitAddon()
      terminal.loadAddon(fit)
      terminal.open(view.terminal)
      filePanel = window.createSftpPanel(call, () => { fit.fit(); updateSize() })
      terminal.onData((input) => {
        const current = selected
        if (!current) return
        inputTail = inputTail.then(async () => {
          if (selected !== current) return
          try {
            await call('send_input', { sessionId: current.id, input })
          } catch (error) {
            showError(error)
          }
        })
      })
      new ResizeObserver(updateSize).observe(view.terminal)
      fit.fit()
      await reload()
    } catch (error) {
      showError(error)
    }
  }

  void initialize()
})()
