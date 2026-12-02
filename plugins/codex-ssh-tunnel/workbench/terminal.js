(() => {
  const { translate: t, setLanguage, getPreference } = window.sshWorkbenchLocale
  const el = (id) => document.getElementById(id)

  const messages = {
    HOST_LIBRARY_UNAVAILABLE: 'Open the local SSH manager to save a host and grant this project access.',
    HOST_PROJECT_UNAVAILABLE: 'Open a saved local Codex project chat, then refresh.',
    HOST_CHAT_NOT_SAVED: 'This project chat has no saved message yet. Initialize it to find the authorized hosts.',
    HOST_THREAD_MISSING: 'Open SSH Workbench beside a local project chat.',
    HOST_KEY_UNCONFIRMED: 'HOST_KEY_UNCONFIRMED',
    HOST_KEY_CHANGED: 'HOST_KEY_CHANGED',
    HOST_NOT_AUTHORIZED: 'HOST_NOT_AUTHORIZED',
    HOST_PROJECT_CHANGED: 'HOST_PROJECT_CHANGED',
    GRANT_CONFLICT: 'GRANT_CONFLICT',
    HOST_CONFLICT: 'HOST_CONFLICT',
    SFTP_DISABLED: 'SFTP_DISABLED',
    SSH_SESSION_CAPABILITY_MISMATCH: 'SSH_SESSION_CAPABILITY_MISMATCH',
    SSH_SESSION_NOT_FOUND: 'SSH_SESSION_NOT_FOUND',
    SSH_TERMINAL_EXITED: 'SSH_TERMINAL_EXITED',
    SSH_CONNECTION_REFUSED: 'SSH_CONNECTION_REFUSED',
    SSH_CONNECTION_TIMEOUT: 'SSH_CONNECTION_TIMEOUT',
    SSH_CONNECTION_FAILED: 'SSH_CONNECTION_FAILED',
    SSH_CONNECTION_CLOSED: 'SSH_CONNECTION_CLOSED',
    SSH_AUTHENTICATION_FAILED: 'SSH_AUTHENTICATION_FAILED',
    SSH_IDENTITY_FILE_UNAVAILABLE: 'SSH_IDENTITY_FILE_UNAVAILABLE',
    SECRET_UNAVAILABLE: 'SECRET_UNAVAILABLE',
    NATIVE_MANAGER_UNAVAILABLE: 'NATIVE_MANAGER_UNAVAILABLE',
    BROKER_STARTUP_FAILED: 'BROKER_STARTUP_FAILED',
  }

  const state = {
    projectEpoch: 0,
    reloadSeq: 0,
    projectRoot: null,
    projectName: '',
    grantToken: null,
    hosts: [],
    pendingFingerprints: [],
    sessions: [],
    activeTab: 'sessions',
    hostSubView: 'list',
    hostTest: null,
    hostListScrollTop: 0,
    openSshPreview: null,
    authSearch: '',
    hostsSearch: '',
    draftGrantedIds: new Set(),
    serverGrantedIds: new Set(),
    authDirty: false,
    selectedSession: null,
    terminalExpanded: true,
    busyAction: false,
    canSendMessage: false,
    availableDisplayModes: [],
    displayMode: 'inline',
    pathExpanded: false,
  }

  let terminal
  let fit
  let filePanel
  let pollTimer
  let resizeTimer
  let backgroundWatchTimer
  let inputTail = Promise.resolve()
  let hostLocale = navigator.language

  const view = {
    main: document.querySelector('main'),
    projectBtn: el('project-name-btn'),
    projectBadge: el('project-name'),
    projectPathBox: el('project-full-path-box'),
    projectPathText: el('project-full-path'),
    copyPathBtn: el('copy-project-path'),
    language: el('language'),
    displayToggle: el('display-mode-toggle'),
    refresh: el('refresh'),
    status: el('status'),
    initChat: el('initialize-chat'),
    tabs: {
      auth: el('tab-auth'),
      hosts: el('tab-hosts'),
      sessions: el('tab-sessions'),
    },
    pages: {
      auth: el('page-auth'),
      hosts: el('page-hosts'),
      sessions: el('page-sessions'),
    },
    authPendingBanner: el('auth-pending-banner'),
    authSummary: el('auth-summary'),
    authSearch: el('auth-search'),
    authEmptyOnboarding: el('auth-empty-onboarding'),
    authGoHosts: el('auth-go-hosts'),
    authList: el('auth-host-list'),
    authDiffBar: el('auth-diff-bar'),
    authDiffText: el('auth-diff-text'),
    authReview: el('auth-review'),
    authSaveBtn: el('auth-save'),
    authDiscardBtn: el('auth-discard'),
    hostsListView: el('hosts-list-view'),
    hostsOpenSshView: el('hosts-openssh-view'),
    hostsDraftView: el('hosts-draft-view'),
    hostsSearch: el('hosts-search'),
    hostsList: el('hosts-library-list'),
    hostNewBtn: el('host-new-btn'),
    hostOpenSshBtn: el('host-openssh-btn'),
    openSshPathInput: el('openssh-path-input'),
    openSshInspectBtn: el('openssh-inspect-btn'),
    openSshPreviewList: el('openssh-preview-list'),
    openSshNativeBtn: el('openssh-native-btn'),
    openSshBackBtn: el('openssh-back-btn'),
    draftForm: el('host-draft-form'),
    draftName: el('draft-name'),
    draftHost: el('draft-host'),
    draftPort: el('draft-port'),
    draftUser: el('draft-user'),
    draftAuth: el('draft-auth'),
    draftBackBtn: el('draft-back-btn'),
    sessionsPendingBanner: el('sessions-pending-banner'),
    sessionsNoAuthBox: el('sessions-no-auth-box'),
    sessionsAuthGoBtn: el('sessions-auth-go'),
    sessionsConnectBox: el('sessions-connect-box'),
    hostsSelect: el('hosts'),
    connectSftp: el('connect-sftp'),
    connectBtn: el('connect'),
    connectNewBtn: el('connect-new'),
    sessionsList: el('sessions-list'),
    sessionWorkspace: el('session-workspace'),
    workspaceSessionTitle: el('workspace-session-title'),
    workspaceSessionCap: el('workspace-session-cap'),
    toggleTerminal: el('toggle-terminal'),
    closeBtn: el('close'),
    terminalEl: el('terminal'),
  }

  function setStatus(message, tone = 'info', ...args) {
    const text = message ? t(message, ...args) : ''
    if (view.status.textContent !== text) view.status.textContent = text
    view.status.dataset.tone = tone
  }

  function showError(error) {
    const code = error?.code || error?.message || String(error)
    setStatus(messages[code] || code, 'error')
    if (code === 'HOST_PROJECT_CHANGED') {
      void reload({ reason: 'project-changed' })
    }
  }

  const bridge = window.createWorkbenchBridge({
    onContextChanged(ctx) {
      if (ctx.locale) {
        hostLocale = ctx.locale
        if (getPreference() === 'auto') {
          setLanguage('auto', { hostLocale })
          rerenderAll()
        }
      }
      if (ctx.displayMode) updateDisplayModeButton(ctx.displayMode)
      if (state.activeTab === 'sessions' && state.selectedSession && !el('terminal-panel').hidden) {
        scheduleResize()
      }
    },
    onVisibilityVisible() {
      void reload({ quiet: true })
    },
  })

  function updateDisplayModeButton(mode) {
    if (mode) state.displayMode = mode
    const canToggle = state.availableDisplayModes.includes('fullscreen') && state.availableDisplayModes.includes('inline')
    view.displayToggle.hidden = !canToggle
    const nextLabel = state.displayMode === 'fullscreen' ? 'Restore' : 'Expand'
    view.displayToggle.textContent = t(nextLabel)
    view.displayToggle.setAttribute('aria-label', t(nextLabel))
  }

  function setTab(name) {
    state.activeTab = name
    for (const key of ['auth', 'hosts', 'sessions']) {
      const active = key === name
      view.tabs[key].setAttribute('aria-selected', String(active))
      view.tabs[key].tabIndex = active ? 0 : -1
      view.pages[key].hidden = !active
    }
    if (name === 'sessions' && state.selectedSession && state.terminalExpanded && filePanel?.getSubView() === 'terminal') {
      fit?.fit()
      scheduleResize()
    }
  }

  // Tablist keyboard navigation (ArrowLeft/Right/Home/End)
  const tabOrder = ['auth', 'hosts', 'sessions']
  for (const [idx, key] of tabOrder.entries()) {
    view.tabs[key].addEventListener('click', () => setTab(key))
    view.tabs[key].addEventListener('keydown', (event) => {
      let nextIdx = idx
      if (event.key === 'ArrowRight') nextIdx = (idx + 1) % tabOrder.length
      else if (event.key === 'ArrowLeft') nextIdx = (idx - 1 + tabOrder.length) % tabOrder.length
      else if (event.key === 'Home') nextIdx = 0
      else if (event.key === 'End') nextIdx = tabOrder.length - 1
      else return
      event.preventDefault()
      const nextKey = tabOrder[nextIdx]
      setTab(nextKey)
      view.tabs[nextKey].focus()
    })
  }

  function wipeForProjectSwitch(nextRoot, nextName) {
    state.projectEpoch++
    clearTimeout(pollTimer)
    clearTimeout(resizeTimer)
    state.projectRoot = nextRoot
    state.projectName = nextName || ''
    state.grantToken = null
    state.hosts = []
    state.pendingFingerprints = []
    state.sessions = []
    state.hostSubView = 'list'
    state.hostTest = null
    state.hostListScrollTop = 0
    state.openSshPreview = null
    state.authSearch = ''
    state.hostsSearch = ''
    view.authSearch.value = ''
    view.hostsSearch.value = ''
    state.draftGrantedIds = new Set()
    state.serverGrantedIds = new Set()
    state.authDirty = false
    state.selectedSession = null
    setTerminalExpanded(true)
    state.pathExpanded = false
    view.projectPathBox.hidden = true
    view.projectBtn.setAttribute('aria-expanded', 'false')
    inputTail = Promise.resolve()
    terminal?.reset()
    if (terminal) {
      terminal.options.disableStdin = true
      terminal.options.cursorBlink = false
    }
    filePanel?.clearProject(state.projectEpoch)
    view.sessionWorkspace.hidden = true
    view.closeBtn.disabled = true
  }

  function renderHeader() {
    view.projectBadge.textContent = state.projectRoot
      ? t('Project: {0}', state.projectName)
      : t('No active project')
    view.projectBtn.disabled = !state.projectRoot
    view.projectPathText.textContent = state.projectRoot || ''
    if (!state.projectRoot) {
      state.pathExpanded = false
      view.projectPathBox.hidden = true
    }
    updateDisplayModeButton()
  }

  function renderPendingBanner(container) {
    container.replaceChildren()
    if (!state.pendingFingerprints.length) {
      container.hidden = true
      return
    }
    container.hidden = false
    const title = document.createElement('strong')
    title.textContent = t('Pending host key verifications require attention:')
    container.append(title)
    for (const item of state.pendingFingerprints) {
      const row = document.createElement('div')
      row.className = 'pending-item'
      const text = document.createElement('span')
      text.dataset.noAutoI18n = '1'
      text.textContent = `${item.name} (${item.host}:${item.port}) · ${item.fingerprint}`
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.textContent = t('Verify Fingerprint')
      btn.addEventListener('click', () => void runAction({ action: 'review_fingerprint', challengeId: item.id }))
      row.append(text, btn)
      container.append(row)
    }
  }

  function renderAuthPage() {
    renderPendingBanner(view.authPendingBanner)
    const grantedCount = state.serverGrantedIds.size
    const totalCount = state.hosts.length
    view.authSummary.textContent =
      t('Authorized for current project: {0}', grantedCount) + ' · ' +
      t('Total saved hosts: {0}', totalCount)
    view.authEmptyOnboarding.hidden = !state.projectRoot || (grantedCount > 0 && totalCount > 0)
    view.authEmptyOnboarding.querySelector('p').textContent = totalCount === 0
      ? t('No hosts in library yet.')
      : t('This project has no authorized hosts yet. Check hosts below and save, or create/import in Host Library.')

    const query = state.authSearch.trim().toLowerCase()
    const filtered = state.hosts.filter((host) =>
      !query || [host.name, host.host, host.username].some((field) => String(field).toLowerCase().includes(query)),
    )

    view.authList.replaceChildren()
    if (state.hosts.length && !filtered.length) {
      const empty = document.createElement('p')
      empty.className = 'muted'
      empty.textContent = t('No matching hosts.')
      view.authList.append(empty)
    }

    for (const host of filtered) {
      const row = document.createElement('div')
      row.className = 'card-row'
      const label = document.createElement('label')
      label.className = 'check-row'
      const cb = document.createElement('input')
      cb.type = 'checkbox'
      cb.checked = state.draftGrantedIds.has(host.id)
      cb.disabled = state.busyAction
      cb.addEventListener('change', () => {
        if (cb.checked) state.draftGrantedIds.add(host.id)
        else state.draftGrantedIds.delete(host.id)
        syncAuthDiffBar()
      })
      const primary = document.createElement('div')
      primary.className = 'row-title'
      primary.dataset.noAutoI18n = '1'
      primary.textContent = host.name
      label.append(cb, primary)

      // Keep selectable endpoint & badges outside <label> so copying text never toggles the checkbox.
      const details = document.createElement('div')
      details.className = 'auth-details'
      const endpointRow = document.createElement('div')
      endpointRow.className = 'endpoint-row'
      const secondary = document.createElement('div')
      secondary.className = 'row-sub selectable'
      secondary.dataset.noAutoI18n = '1'
      secondary.textContent = `${host.username}@${host.host}:${host.port}`
      const copyBtn = makeCopyButton(secondary.textContent)
      endpointRow.append(secondary, copyBtn)

      const badges = document.createElement('div')
      badges.className = 'badges'
      badges.append(
        makeBadge(host.authMethod === 'password' ? t('Password') : t('Key file'), 'neutral'),
        makeBadge((host.trusted ? '✓ ' : '! ') + (host.trusted ? t('Fingerprint trusted') : t('Fingerprint pending review')),
          host.trusted ? 'ok' : 'warn'),
        makeBadge((host.grantedToCurrent ? '✓ ' : '') + (host.grantedToCurrent ? t('Authorized') : t('Unauthorized')),
          host.grantedToCurrent ? 'ok' : 'neutral'),
      )
      details.append(endpointRow, badges)
      row.append(label, details)
      view.authList.append(row)
    }
    syncAuthDiffBar()
  }

  function computeGrantDiff() {
    const grantHostIds = [...state.draftGrantedIds].filter((id) => !state.serverGrantedIds.has(id))
    const revokeHostIds = [...state.serverGrantedIds].filter((id) => !state.draftGrantedIds.has(id))
    return { grantHostIds, revokeHostIds }
  }

  function syncAuthDiffBar() {
    const { grantHostIds, revokeHostIds } = computeGrantDiff()
    state.authDirty = grantHostIds.length > 0 || revokeHostIds.length > 0
    view.authDiffBar.hidden = !state.authDirty
    view.authReview.replaceChildren()
    if (state.authDirty) {
      view.authDiffText.textContent = t('Pending changes: +{0} grant · -{1} revoke', grantHostIds.length, revokeHostIds.length)
      for (const [ids, label] of [[grantHostIds, 'Grant access: {0}'], [revokeHostIds, 'Revoke access: {0}']]) {
        if (!ids.length) continue
        const line = document.createElement('p')
        line.className = 'muted'
        line.textContent = t(label, state.hosts.filter((host) => ids.includes(host.id)).map((host) => host.name).join(', '))
        view.authReview.append(line)
      }
      view.authSaveBtn.disabled = state.busyAction
      view.authDiscardBtn.disabled = state.busyAction
    }
  }

  function renderHostsPage() {
    view.hostsListView.hidden = state.hostSubView !== 'list'
    view.hostsOpenSshView.hidden = state.hostSubView !== 'openssh'
    view.hostsDraftView.hidden = state.hostSubView !== 'draft'
    if (state.hostSubView === 'openssh') {
      renderOpenSshPreview()
      return
    }
    if (state.hostSubView === 'draft') return

    const query = state.hostsSearch.trim().toLowerCase()
    const filtered = state.hosts.filter((host) =>
      !query || [host.name, host.host, host.username].some((field) => String(field).toLowerCase().includes(query)),
    )
    view.hostsList.replaceChildren()
    if (!state.hosts.length) {
      const empty = document.createElement('p')
      empty.className = 'muted'
      empty.textContent = t('No hosts in library yet.')
      view.hostsList.append(empty)
    } else if (!filtered.length) {
      const empty = document.createElement('p')
      empty.className = 'muted'
      empty.textContent = t('No matching hosts.')
      view.hostsList.append(empty)
    }
    for (const host of filtered) {
      const card = document.createElement('article')
      card.className = 'card-row host-card'
      const head = document.createElement('div')
      head.className = 'row-meta'
      const primary = document.createElement('div')
      primary.className = 'row-title'
      primary.dataset.noAutoI18n = '1'
      primary.textContent = host.name
      const secondary = document.createElement('div')
      secondary.className = 'row-sub selectable'
      secondary.dataset.noAutoI18n = '1'
      secondary.textContent = `${host.username}@${host.host}:${host.port}`
      const badges = document.createElement('div')
      badges.className = 'badges'
      badges.append(
        makeBadge(host.authMethod === 'password' ? t('Password') : t('Key file'), 'neutral'),
        makeBadge(t('Granted to {0} project(s)', host.grantsCount), host.grantedToCurrent ? 'ok' : 'neutral'),
      )
      head.append(primary, secondary, badges)

      const actions = document.createElement('div')
      actions.className = 'row-actions'
      const test = state.hostTest?.hostId === host.id && state.hostTest.endpointVersion === host.endpointVersion
        ? state.hostTest : null
      const testBtn = makeActionButton('Test Connection', () => void testHost(host))
      testBtn.setAttribute('aria-expanded', String(Boolean(test)))
      testBtn.setAttribute('aria-controls', 'host-test-' + host.id)
      const editBtn = makeActionButton('Edit', () => void runAction({
        action: 'edit_host',
        hostId: host.id,
        expectedEndpointVersion: host.endpointVersion,
      }))
      const delBtn = makeActionButton('Delete', () => void runAction({
        action: 'delete_host',
        hostId: host.id,
        expectedEndpointVersion: host.endpointVersion,
      }), 'danger-btn')
      for (const b of [testBtn, editBtn, delBtn]) b.disabled = state.busyAction || !state.projectRoot
      testBtn.disabled ||= Boolean(test?.pending)
      actions.append(testBtn, editBtn, delBtn)
      card.append(head, actions)
      if (test) card.append(renderHostTest(host, test))
      view.hostsList.append(card)
    }
  }

  function renderHostTest(host, test) {
    const panel = document.createElement('div')
    panel.id = 'host-test-' + host.id
    panel.className = 'host-test-result'
    const result = test.result
    const status = document.createElement('output')
    status.className = 'status-bar'
    status.setAttribute('role', 'status')
    const labels = {
      CONNECTED: 'SSH login verified.',
      SSH_HOST_REACHABLE: 'SSH server reachable. Login requires project access or confirmation in Windows.',
      HOST_KEY_CHANGED: 'Host key changed. Verify the fingerprint before signing in.',
      HOST_KEY_UNCONFIRMED: 'First connection. Verify the fingerprint before signing in.',
    }
    const code = result?.status
    status.textContent = t(test.pending ? 'Testing SSH connection…' : labels[code] || messages[code] || code || '')
    status.dataset.tone = test.pending ? 'info'
      : code === 'CONNECTED' || code === 'SSH_HOST_REACHABLE' ? 'ok'
        : result?.fingerprint ? 'warn' : 'error'
    panel.append(status)
    if (result?.fingerprint) {
      for (const [label, value] of [['Observed key: {0}', result.fingerprint], ['Saved key: {0}', result.previousFingerprint]]) {
        if (!value) continue
        const details = document.createElement('div')
        details.className = 'row-sub selectable'
        details.textContent = t(label, value)
        panel.append(details)
      }
    }
    const actions = document.createElement('div')
    actions.className = 'row-actions'
    if (result?.challengeId || (result?.authorized === false && (result?.fingerprint || code === 'SSH_HOST_REACHABLE'))) {
      const isReview = Boolean(result.challengeId)
      const confirm = makeActionButton(isReview || result.fingerprint ? 'Verify host key in Windows' : 'Verify login in Windows',
        async () => {
          const reply = await runAction(isReview ? { action: 'review_fingerprint', challengeId: result.challengeId }
            : { action: 'test_host', hostId: host.id, expectedEndpointVersion: host.endpointVersion })
          if (state.hostTest !== test || !['CONNECTED', 'TRUSTED'].includes(reply?.status)) return
          const current = state.hosts.find(({ id }) => id === host.id)
          if (!current) return
          if (isReview) void testHost(current)
          else {
            test.endpointVersion = current.endpointVersion
            test.result = { status: reply.status }
            renderHostsPage()
          }
        }, 'primary-btn')
      confirm.disabled = state.busyAction
      actions.append(confirm)
    }
    actions.append(makeActionButton('Hide test result', () => {
      state.hostTest = null
      renderHostsPage()
    }))
    panel.append(actions)
    return panel
  }

  async function testHost(host) {
    const test = { hostId: host.id, endpointVersion: host.endpointVersion, pending: true, result: null }
    state.hostTest = test
    renderHostsPage()
    try {
      test.result = await bridge.call('inspect_host_connection', {
        hostId: host.id, expectedEndpointVersion: host.endpointVersion,
      })
    } catch (error) {
      test.result = { status: error?.code || error?.message }
      if (state.hostTest === test && isFatal(test.result.status)) showError(error)
    } finally {
      test.pending = false
      if (state.hostTest === test) renderHostsPage()
    }
  }

  function renderOpenSshPreview() {
    view.openSshPreviewList.replaceChildren()
    const preview = state.openSshPreview
    if (!preview) return
    if (preview.missing || !preview.entries?.length) {
      const msg = document.createElement('p')
      msg.className = 'muted'
      msg.textContent = t('No ~/.ssh/config file found on this machine, or no literal Host entries present.')
      view.openSshPreviewList.append(msg)
      return
    }
    for (const entry of preview.entries) {
      const card = document.createElement('div')
      card.className = 'card-row'
      const title = document.createElement('div')
      title.className = 'row-title'
      title.dataset.noAutoI18n = '1'
      title.textContent = `${entry.name} (${entry.username}@${entry.host}:${entry.port})`
      const sub = document.createElement('div')
      sub.className = 'row-sub selectable'
      sub.dataset.noAutoI18n = '1'
      sub.textContent = entry.identityFile || t('Password')
      const badges = document.createElement('div')
      badges.className = 'badges'
      if (entry.collision) badges.append(makeBadge(t('Already saved (matching endpoint or alias)'), 'warn'))
      if (entry.warnings?.length) {
        badges.append(makeBadge(t('Warnings: {0}', entry.warnings.map((w) => w.code).join(', ')), 'warn'))
      }
      card.append(title, sub, badges)
      view.openSshPreviewList.append(card)
    }
  }

  function renderSessionsPage() {
    renderPendingBanner(view.sessionsPendingBanner)
    const authorizedHosts = state.hosts.filter((host) => host.grantedToCurrent)
    const hasAuth = authorizedHosts.length > 0
    view.sessionsNoAuthBox.hidden = !state.projectRoot || hasAuth
    view.sessionsConnectBox.hidden = !state.projectRoot || !hasAuth

    const prevHost = view.hostsSelect.value
    view.hostsSelect.replaceChildren(new Option(t('Select a host'), ''))
    for (const host of authorizedHosts) {
      view.hostsSelect.add(new Option(`${host.name} · ${host.username}@${host.host}:${host.port}`, host.id))
    }
    if (authorizedHosts.some((h) => h.id === prevHost)) view.hostsSelect.value = prevHost
    else if (authorizedHosts.length === 1) view.hostsSelect.value = authorizedHosts[0].id
    view.hostsSelect.disabled = !hasAuth || state.busyAction
    view.connectBtn.disabled = !view.hostsSelect.value || state.busyAction
    view.connectNewBtn.disabled = !view.hostsSelect.value || state.busyAction

    view.sessionsList.replaceChildren()
    if (!state.sessions.length) {
      const empty = document.createElement('p')
      empty.className = 'muted'
      empty.textContent = t('No active sessions in this project.')
      view.sessionsList.append(empty)
    }
    for (const session of state.sessions) {
      const host = state.hosts.find((h) => h.id === session.hostId)
      const isSelected = state.selectedSession?.id === session.id
      const card = document.createElement('div')
      card.className = 'card-row session-card' + (isSelected ? ' is-active' : '')
      const meta = document.createElement('div')
      meta.className = 'row-meta'
      const title = document.createElement('div')
      title.className = 'row-title'
      title.dataset.noAutoI18n = '1'
      title.textContent = host ? `${host.name} (${host.host}:${host.port})` : session.hostId.slice(0, 8)
      const badges = document.createElement('div')
      badges.className = 'badges'
      const stateTone = session.state === 'connected' ? 'ok' : session.state === 'reconnecting' ? 'warn' : 'danger'
      const stateIcon = session.state === 'connected' ? '● ' : session.state === 'reconnecting' ? '↻ ' : '✕ '
      badges.append(
        makeBadge(stateIcon + t(session.state), stateTone),
        makeBadge(session.sftp ? t('Terminal + SFTP') : t('Terminal Only'), session.sftp ? 'ok' : 'neutral'),
      )
      meta.append(title, badges)
      const actions = document.createElement('div')
      actions.className = 'row-actions'
      const currentSubView = isSelected ? filePanel?.getSubView() : null
      const termBtn = makeActionButton('Terminal', () => selectSession(session.id, { subView: 'terminal' }),
        currentSubView === 'terminal' ? 'primary-btn' : '')
      termBtn.setAttribute('aria-pressed', String(currentSubView === 'terminal'))
      const filesBtn = makeActionButton('Files', () => selectSession(session.id, { subView: 'files' }),
        currentSubView === 'files' ? 'primary-btn' : '')
      filesBtn.setAttribute('aria-pressed', String(currentSubView === 'files'))
      const closeSessionBtn = makeActionButton('Close session', () => void closeSessionById(session.id), 'danger-btn')
      actions.append(termBtn, filesBtn, closeSessionBtn)
      card.append(meta, actions)
      view.sessionsList.append(card)
    }

    const active = state.selectedSession && state.sessions.find((s) => s.id === state.selectedSession.id)
    if (state.selectedSession && !active) {
      selectSession('')
    } else if (active) {
      const host = state.hosts.find((h) => h.id === active.hostId)
      view.sessionWorkspace.hidden = false
      view.workspaceSessionTitle.textContent = t('Session: {0}', host ? host.name : active.id.slice(0, 8))
      view.workspaceSessionCap.textContent = t(active.sftp ? 'Terminal + SFTP' : 'Terminal Only')
      view.workspaceSessionCap.className = 'badge ' + (active.sftp ? 'badge-ok' : 'badge-neutral')
      setTerminalExpanded(state.terminalExpanded)
      filePanel?.setSession(active)
    } else {
      view.sessionWorkspace.hidden = true
      filePanel?.setSession(null)
    }
  }

  function rerenderAll({ renderHosts = true } = {}) {
    renderHeader()
    renderAuthPage()
    if (renderHosts) renderHostsPage()
    renderSessionsPage()
  }

  function makeBadge(text, tone) {
    const span = document.createElement('span')
    span.className = 'badge badge-' + tone
    span.textContent = text
    return span
  }

  function makeActionButton(key, onClick, extraClass = '') {
    const btn = document.createElement('button')
    btn.type = 'button'
    if (extraClass) btn.className = extraClass
    btn.textContent = t(key)
    btn.addEventListener('click', onClick)
    return btn
  }

  function makeCopyButton(value) {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'copy-mini'
    btn.textContent = t('Copy')
    btn.addEventListener('click', async () => {
      try {
        await navigator.clipboard?.writeText(value)
        btn.textContent = t('Copied')
        setTimeout(() => { btn.textContent = t('Copy') }, 1200)
      } catch {}
    })
    return btn
  }

  async function reload({ quiet = false, reason = '' } = {}) {
    const seq = ++state.reloadSeq
    const startEpoch = state.projectEpoch
    if (!quiet) view.refresh.disabled = true
    try {
      const snapshot = await bridge.call('workbench_snapshot')
      if (seq !== state.reloadSeq || startEpoch !== state.projectEpoch) return false
      view.initChat.hidden = true
      const pref = snapshot.uiPreferences?.language ?? 'auto'
      const languageChanged = pref !== getPreference()
      if (languageChanged) {
        setLanguage(pref, { hostLocale })
      }
      const isProjectSwitch = snapshot.projectRoot !== state.projectRoot
      if (isProjectSwitch) {
        wipeForProjectSwitch(snapshot.projectRoot, snapshot.projectName)
      }
      const incomingHosts = snapshot.hosts ?? []
      const hostsChanged = JSON.stringify(state.hosts) !== JSON.stringify(incomingHosts)
      state.grantToken = snapshot.grantToken
      state.hosts = incomingHosts
      state.pendingFingerprints = snapshot.pendingFingerprints ?? []
      state.sessions = snapshot.sessions ?? []
      const nextServerGranted = new Set(state.hosts.filter((h) => h.grantedToCurrent).map((h) => h.id))
      if (isProjectSwitch || !state.authDirty) {
        state.serverGrantedIds = nextServerGranted
        state.draftGrantedIds = new Set(nextServerGranted)
      } else {
        state.serverGrantedIds = nextServerGranted
      }
      if (isProjectSwitch) {
        const defaultTab = nextServerGranted.size > 0 || state.sessions.length > 0 ? 'sessions' : 'auth'
        setTab(defaultTab)
        if (reason === 'project-changed') setStatus('Active Codex chat switched to another project.', 'warn')
        else if (!quiet) setStatus('')
      } else if (!quiet) {
        setStatus('')
      }
      rerenderAll({ renderHosts: isProjectSwitch || languageChanged || hostsChanged })
      return true
    } catch (error) {
      if (seq !== state.reloadSeq || startEpoch !== state.projectEpoch) return false
      const code = error?.code || error?.message
      if (code === 'HOST_CHAT_NOT_SAVED' || code === 'HOST_PROJECT_UNAVAILABLE' || code === 'HOST_THREAD_MISSING') {
        if (state.projectRoot !== null) wipeForProjectSwitch(null, '')
        view.initChat.hidden = code !== 'HOST_CHAT_NOT_SAVED'
        rerenderAll()
      }
      if (!quiet || isFatal(code)) showError(error)
      return false
    } finally {
      if (!quiet) view.refresh.disabled = false
    }
  }

  function isFatal(code) {
    return code === 'HOST_CHAT_NOT_SAVED' || code === 'HOST_PROJECT_UNAVAILABLE' ||
      code === 'HOST_THREAD_MISSING' || code === 'HOST_PROJECT_CHANGED'
  }

  async function runAction(payload) {
    if (state.busyAction) return null
    const startEpoch = state.projectEpoch
    state.busyAction = true
    setStatus('Confirming in native window…', 'info')
    rerenderAll()
    try {
      const result = await bridge.call('workbench_action', payload, 600000)
      if (startEpoch !== state.projectEpoch) return null
      if (result.status === 'COMMITTED' || result.status === 'CONNECTED' || result.status === 'TRUSTED') {
        if (payload.action === 'save_grants') {
          state.authDirty = false
        } else if (payload.action === 'edit_host' && state.hostSubView === 'draft') {
          state.hostSubView = 'list'
        } else if (payload.action === 'import_openssh' && state.hostSubView === 'openssh') {
          state.hostSubView = 'list'
          state.openSshPreview = null
        }
        await reload({ quiet: true })
        if (payload.action === 'save_grants') setStatus('Project grants updated.', 'ok')
        else if (payload.action === 'test_host') {
          setStatus(result.trusted ? 'Host key trusted during test & login succeeded.' : 'Test succeeded (0 grants, 0 sessions left).', 'ok')
        } else if (payload.action === 'edit_host') {
          setStatus(payload.hostId ? 'Host updated.' : result.grantedCurrentProject ? 'Host created and granted to current project.' : 'Host created.', 'ok')
        } else if (payload.action === 'delete_host') setStatus('Host deleted.', 'ok')
        else if (payload.action === 'import_openssh') setStatus('Imported {0} host(s).', 'ok', result.importedIds?.length ?? 0)
        else setStatus('')
      } else if (result.status === 'CANCELLED' || result.status === 'DECLINED') {
        setStatus('Action cancelled in native confirmation window.', 'warn')
      } else if (result.status) {
        setStatus(messages[result.status] || result.status, 'warn')
        await reload({ quiet: true })
      }
      return result
    } catch (error) {
      if (startEpoch !== state.projectEpoch) return null
      const code = error?.code || error?.message
      if (code === 'GRANT_CONFLICT' || code === 'HOST_CONFLICT') {
        state.authDirty = false
        await reload({ quiet: true })
        setStatus('Data changed elsewhere before save. State refreshed — please review and retry.', 'warn')
      } else {
        showError(error)
      }
      return null
    } finally {
      state.busyAction = false
      rerenderAll()
    }
  }

  function setTerminalExpanded(expanded) {
    state.terminalExpanded = expanded
    view.toggleTerminal.textContent = t(expanded ? 'Collapse terminal' : 'Expand terminal')
    view.toggleTerminal.setAttribute('aria-expanded', String(expanded))
    view.terminalEl.hidden = !expanded
  }

  function focusTerminal() {
    if (!state.terminalExpanded || filePanel?.getSubView() !== 'terminal') return
    fit?.fit()
    terminal?.focus()
    scheduleResize()
  }

  function selectSession(id, { subView } = {}) {
    if (id && state.selectedSession?.id === id) {
      if (subView === 'terminal') setTerminalExpanded(true)
      if (subView) filePanel?.setSubView(subView)
      focusTerminal()
      renderSessionsPage()
      return
    }
    clearTimeout(pollTimer)
    const active = id ? state.sessions.find((s) => s.id === id) : null
    if (!active) {
      state.selectedSession = null
      view.closeBtn.disabled = true
      view.sessionWorkspace.hidden = true
      filePanel?.setSession(null)
      terminal?.reset()
      if (terminal) {
        terminal.options.disableStdin = true
        terminal.options.cursorBlink = false
      }
      renderSessionsPage()
      return
    }
    state.selectedSession = { id: active.id, hostId: active.hostId, sftp: active.sftp, cursor: 0, generation: undefined }
    setTerminalExpanded(true)
    view.closeBtn.disabled = false
    view.sessionWorkspace.hidden = false
    if (subView) filePanel?.setSubView(subView)
    filePanel?.setSession(active)
    terminal.reset()
    terminal.options.disableStdin = false
    terminal.options.cursorBlink = true
    focusTerminal()
    renderSessionsPage()
    void readOutput(state.selectedSession, state.projectEpoch)
  }

  async function readOutput(current, epoch) {
    if (state.selectedSession !== current || epoch !== state.projectEpoch) return
    try {
      const result = await bridge.call('read_session', {
        sessionId: current.id,
        cursor: current.cursor,
        generation: current.generation,
        maxBytes: 64 * 1024,
      })
      if (state.selectedSession !== current || epoch !== state.projectEpoch) return
      if (result.reset) {
        terminal.reset()
        terminal.write(t('[Reconnected. A new shell has started.]') + '\r\n')
      }
      if (result.dropped) terminal.write(t('[Older terminal output was discarded.]') + '\r\n')
      if (result.text) terminal.write(result.text)
      current.cursor = result.cursor
      current.generation = result.generation
      const sRecord = state.sessions.find((s) => s.id === current.id)
      if (sRecord && sRecord.state !== result.state) {
        sRecord.state = result.state
        renderSessionsPage()
      }
      if (result.terminal === 'exited') setStatus('Remote shell exited.', 'warn')
      if (result.state === 'disconnected' || result.terminal === 'exited') return
      pollTimer = setTimeout(() => void readOutput(current, epoch), result.hasMore ? 0 : 200)
    } catch (error) {
      if (state.selectedSession !== current || epoch !== state.projectEpoch) return
      showError(error)
      const code = error?.code || error?.message
      if (code === 'SSH_SESSION_NOT_FOUND' || code === 'HOST_NOT_AUTHORIZED' || code === 'HOST_AUTHORIZATION_CHANGED') {
        selectSession('')
        void reload({ quiet: true })
      } else {
        pollTimer = setTimeout(() => void readOutput(current, epoch), 800)
      }
    }
  }

  function scheduleResize() {
    clearTimeout(resizeTimer)
    resizeTimer = setTimeout(() => {
      const current = state.selectedSession
      const epoch = state.projectEpoch
      if (!current || !state.terminalExpanded || filePanel?.getSubView() !== 'terminal' || state.activeTab !== 'sessions') return
      fit?.fit()
      const { cols, rows } = terminal
      if (cols < 1 || rows < 1) return
      const dims = cols + 'x' + rows
      if (current.dimensions === dims) return
      current.dimensions = dims
      bridge.call('resize_session', { sessionId: current.id, cols, rows }).catch((error) => {
        if (state.selectedSession !== current || epoch !== state.projectEpoch) return
        current.dimensions = undefined
        if ((error?.code || error?.message) !== 'SSH_RECONNECTING') showError(error)
      })
    }, 150)
  }

  async function connectHost(hostId, { mode = 'reuse', sftp = view.connectSftp.checked, openFiles = false } = {}) {
    if (!hostId || state.busyAction) return
    const epoch = state.projectEpoch
    view.connectBtn.disabled = true
    view.connectNewBtn.disabled = true
    setStatus('Connecting…', 'info')
    try {
      const created = await bridge.call('create_session', { hostId, mode, sftp })
      if (epoch !== state.projectEpoch) return
      await reload({ quiet: true })
      if (epoch !== state.projectEpoch) return
      selectSession(created.id, { subView: openFiles ? 'files' : 'terminal' })
      setStatus('Connected', 'ok')
    } catch (error) {
      if (epoch === state.projectEpoch) showError(error)
    } finally {
      if (epoch === state.projectEpoch) {
        view.connectBtn.disabled = !view.hostsSelect.value || state.busyAction
        view.connectNewBtn.disabled = !view.hostsSelect.value || state.busyAction
      }
    }
  }

  async function closeSessionById(sessionId) {
    if (!sessionId) return
    const epoch = state.projectEpoch
    try {
      await bridge.call('close_session', { sessionId })
      if (epoch !== state.projectEpoch) return
      if (state.selectedSession?.id === sessionId) selectSession('')
      await reload({ quiet: true })
    } catch (error) {
      if (epoch === state.projectEpoch) showError(error)
    }
  }

  // Event wiring
  view.projectBtn.addEventListener('click', () => {
    if (!state.projectRoot) return
    state.pathExpanded = !state.pathExpanded
    view.projectPathBox.hidden = !state.pathExpanded
    view.projectBtn.setAttribute('aria-expanded', String(state.pathExpanded))
  })
  view.copyPathBtn.addEventListener('click', async () => {
    if (!state.projectRoot) return
    try {
      await navigator.clipboard?.writeText(state.projectRoot)
      view.copyPathBtn.textContent = t('Copied')
      setTimeout(() => { view.copyPathBtn.textContent = t('Copy') }, 1400)
    } catch {}
  })
  view.displayToggle.addEventListener('click', async () => {
    const nextMode = state.displayMode === 'fullscreen' ? 'inline' : 'fullscreen'
    try {
      const res = await bridge.request('ui/request-display-mode', { mode: nextMode })
      if (res?.mode) updateDisplayModeButton(res.mode)
    } catch {}
  })
  view.language.addEventListener('change', async () => {
    const nextLang = view.language.value
    setLanguage(nextLang, { hostLocale, notify: true })
    rerenderAll()
    try {
      await bridge.call('set_ui_preference', { language: nextLang })
    } catch {}
  })
  view.refresh.addEventListener('click', () => void reload())
  view.initChat.addEventListener('click', async () => {
    if (!state.canSendMessage) {
      setStatus('Send “List this project’s authorized SSH hosts” in this chat, then refresh the workbench.', 'info')
      return
    }
    view.initChat.disabled = true
    try {
      const res = await bridge.request('ui/message', {
        role: 'user',
        content: [{ type: 'text', text: t('List this project’s authorized SSH hosts.') }],
      }, 5000)
      if (res?.isError) throw new Error('rejected')
      for (let i = 0; i < 8; i++) {
        if (await reload({ quiet: true })) return
        await new Promise((r) => setTimeout(r, 1000))
      }
      setStatus('The message was sent. Refresh when it appears in the chat.', 'info')
    } catch {
      setStatus('Send “List this project’s authorized SSH hosts” in this chat, then refresh the workbench.', 'info')
    } finally {
      view.initChat.disabled = false
    }
  })

  // Page 1: Auth events
  view.authSearch.addEventListener('input', () => {
    state.authSearch = view.authSearch.value
    renderAuthPage()
  })
  view.authGoHosts.addEventListener('click', () => setTab('hosts'))
  view.authDiscardBtn.addEventListener('click', () => {
    state.draftGrantedIds = new Set(state.serverGrantedIds)
    renderAuthPage()
  })
  view.authSaveBtn.addEventListener('click', () => {
    const { grantHostIds, revokeHostIds } = computeGrantDiff()
    if (!grantHostIds.length && !revokeHostIds.length) return
    const expectedHostVersions = {}
    for (const host of state.hosts) {
      if (grantHostIds.includes(host.id) || revokeHostIds.includes(host.id)) {
        expectedHostVersions[host.id] = host.endpointVersion
      }
    }
    void runAction({
      action: 'save_grants',
      grantHostIds,
      revokeHostIds,
      expectedGrantToken: state.grantToken,
      expectedHostVersions,
    })
  })

  // Page 2: Host Library events
  view.hostsSearch.addEventListener('input', () => {
    state.hostsSearch = view.hostsSearch.value
    renderHostsPage()
  })
  view.hostNewBtn.addEventListener('click', () => {
    state.hostListScrollTop = view.pages.hosts.scrollTop
    state.hostSubView = 'draft'
    renderHostsPage()
    view.draftName.focus()
  })
  view.hostOpenSshBtn.addEventListener('click', async () => {
    state.hostListScrollTop = view.pages.hosts.scrollTop
    state.hostSubView = 'openssh'
    renderHostsPage()
    try {
      const preview = await bridge.call('inspect_openssh_preview', {})
      state.openSshPreview = preview
      view.openSshPathInput.value = preview.path || ''
      renderOpenSshPreview()
    } catch (error) {
      showError(error)
    }
  })
  view.openSshInspectBtn.addEventListener('click', async () => {
    try {
      const path = view.openSshPathInput.value.trim()
      state.openSshPreview = await bridge.call('inspect_openssh_preview', path ? { path } : {})
      renderOpenSshPreview()
    } catch (error) {
      showError(error)
    }
  })
  view.openSshPathInput.addEventListener('keydown', (event) => {
    if (event.isComposing || event.keyCode === 229 || event.key !== 'Enter') return
    event.preventDefault()
    view.openSshInspectBtn.click()
  })
  view.openSshNativeBtn.addEventListener('click', () => {
    const path = view.openSshPathInput.value.trim()
    void runAction({ action: 'import_openssh', ...(path ? { openSshPath: path } : {}) })
  })
  view.openSshBackBtn.addEventListener('click', () => {
    state.hostSubView = 'list'
    renderHostsPage()
    view.pages.hosts.scrollTop = state.hostListScrollTop
  })
  view.draftBackBtn.addEventListener('click', () => {
    state.hostSubView = 'list'
    renderHostsPage()
    view.pages.hosts.scrollTop = state.hostListScrollTop
  })
  view.draftForm.addEventListener('submit', (event) => {
    event.preventDefault()
    const port = Number.parseInt(view.draftPort.value || '22', 10)
    const draft = {
      name: view.draftName.value.trim(),
      host: view.draftHost.value.trim(),
      port: Number.isInteger(port) && port >= 1 && port <= 65535 ? port : 22,
      username: view.draftUser.value.trim(),
      authMethod: view.draftAuth.value === 'password' ? 'password' : 'key',
    }
    void runAction({ action: 'edit_host', draft })
  })

  // Page 3: Sessions events
  view.sessionsAuthGoBtn.addEventListener('click', () => setTab('auth'))
  view.hostsSelect.addEventListener('change', () => {
    view.connectBtn.disabled = !view.hostsSelect.value || state.busyAction
    view.connectNewBtn.disabled = !view.hostsSelect.value || state.busyAction
  })
  view.connectBtn.addEventListener('click', () => void connectHost(view.hostsSelect.value, { mode: 'reuse' }))
  view.connectNewBtn.addEventListener('click', () => void connectHost(view.hostsSelect.value, { mode: 'new' }))
  view.closeBtn.addEventListener('click', () => void closeSessionById(state.selectedSession?.id))
  view.toggleTerminal.addEventListener('click', () => {
    setTerminalExpanded(!state.terminalExpanded)
    focusTerminal()
  })

  window.addEventListener('ssh-language-change', () => {
    filePanel?.rerenderLocale()
    rerenderAll()
  })

  async function initialize() {
    try {
      const { hostContext, hostCapabilities } = await bridge.initialize(view.main.dataset.version)
      hostLocale = hostContext.locale || navigator.language
      state.canSendMessage = Boolean(hostCapabilities?.message?.text)
      state.availableDisplayModes = Array.isArray(hostContext.availableDisplayModes) ? hostContext.availableDisplayModes : []
      if (hostContext.displayMode) state.displayMode = hostContext.displayMode
      setLanguage('auto', { hostLocale })

      terminal = new window.Terminal({
        disableStdin: true,
        cursorBlink: false,
        fontFamily: 'Consolas, monospace',
        fontSize: 13,
        scrollback: 2000,
        theme: { background: '#10151e', foreground: '#e7edf5', cursor: '#61ccbe' },
        allowProposedApi: false,
      })
      fit = new window.FitAddon.FitAddon()
      terminal.loadAddon(fit)
      terminal.open(view.terminalEl)
      terminal.onData((input) => {
        const current = state.selectedSession
        const epoch = state.projectEpoch
        if (!current || !state.terminalExpanded) return
        inputTail = inputTail.then(async () => {
          if (state.selectedSession !== current || epoch !== state.projectEpoch) return
          try {
            await bridge.call('send_input', { sessionId: current.id, input })
          } catch (error) {
            if (epoch === state.projectEpoch) showError(error)
          }
        })
      })

      filePanel = window.createSftpPanel(bridge.call, {
        onShowTerminal() {
          scheduleResize()
        },
        async onOpenSftpSession(sessionObj) {
          await connectHost(sessionObj.hostId, { mode: 'reuse', sftp: true, openFiles: true })
        },
        onSessionInvalid() {
          void reload({ quiet: true })
        },
      })

      if (typeof ResizeObserver === 'function') {
        new ResizeObserver(scheduleResize).observe(view.terminalEl)
      }
      fit.fit()
      await reload()

      backgroundWatchTimer = setInterval(() => {
        if (document.visibilityState === 'visible' && !state.busyAction) {
          void reload({ quiet: true })
        }
      }, 2000)
      window.addEventListener('pagehide', () => {
        clearInterval(backgroundWatchTimer)
        clearTimeout(pollTimer)
        clearTimeout(resizeTimer)
      }, { once: true })
    } catch (error) {
      showError(error)
    }
  }

  void initialize()
})()
