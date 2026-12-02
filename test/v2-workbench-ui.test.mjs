import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

const rootUrl = new URL('../plugins/codex-ssh-tunnel/workbench/', import.meta.url)

function createMockEnvironment() {
  const byId = new Map()
  const windowListeners = new Map()
  const docListeners = new Map()

  function makeClassList(el) {
    const set = new Set()
    const sync = () => { el._className = [...set].join(' ') }
    return {
      add: (...c) => { c.forEach((x) => set.add(x)); sync() },
      remove: (...c) => { c.forEach((x) => set.delete(x)); sync() },
      contains: (c) => set.has(c),
      _resetFromString: (str) => {
        set.clear()
        for (const item of String(str || '').split(/\s+/).filter(Boolean)) set.add(item)
        el._className = str || ''
      },
    }
  }

  function makeElement(tag = 'div', id = '') {
    const attrs = new Map()
    const listeners = new Map()
    const dataset = {}
    const style = { setProperty: () => {} }
    const el = {
      tagName: tag.toUpperCase(),
      id,
      _className: '',
      children: [],
      parentElement: null,
      hidden: false,
      disabled: false,
      checked: false,
      draggable: false,
      open: false,
      required: false,
      returnValue: '',
      value: '',
      type: tag === 'button' ? 'button' : 'text',
      tabIndex: 0,
      scrollTop: 0,
      dataset,
      style,
      options: [],
      set className(v) { el.classList._resetFromString(v) },
      get className() { return el._className },
      get textContent() {
        if (el.children.length === 0) return el._text ?? ''
        return el.children.map((c) => c.nodeType === 3 ? c.nodeValue : c.textContent).join('')
      },
      set textContent(v) {
        el.children = []
        el._text = String(v ?? '')
      },
      append: (...nodes) => {
        for (const node of nodes) {
          const item = typeof node === 'string' ? { nodeType: 3, nodeValue: node, parentElement: el } : node
          item.parentElement = el
          el.children.push(item)
        }
      },
      replaceChildren: (...nodes) => {
        el.children = []
        el.options = []
        for (const node of nodes) el.append(node)
      },
      add: (opt) => {
        el.options.push(opt)
        el.children.push(opt)
        if (el.options.length === 1 && !el.value) el.value = opt.value
      },
      setAttribute: (k, v) => {
        attrs.set(k, String(v))
        if (k === 'id') { el.id = String(v); byId.set(el.id, el) }
      },
      getAttribute: (k) => attrs.get(k) ?? null,
      hasAttribute: (k) => attrs.has(k),
      addEventListener: (type, fn) => {
        if (!listeners.has(type)) listeners.set(type, [])
        listeners.get(type).push(fn)
      },
      dispatchEvent: (event) => {
        for (const fn of listeners.get(event.type) ?? []) fn(event)
        return true
      },
      click: () => {
        for (const fn of listeners.get('click') ?? []) fn({ preventDefault: () => {}, target: el })
      },
      focus: () => {},
      scrollIntoView: () => {},
      closest: (selector) => {
        const attr = selector.match(/^\[([^\]]+)\]$/)?.[1]
        if (!attr) return null
        let cur = el
        while (cur) {
          if (cur.hasAttribute?.(attr) || (attr === 'data-no-auto-i18n' && cur.dataset?.noAutoI18n)) return cur
          cur = cur.parentElement
        }
        return null
      },
      querySelector: (sel) => {
        if (sel === 'p') return findFirst(el, (n) => n.tagName === 'P')
        if (sel === '[aria-pressed="true"]') return findFirst(el, (n) => n.getAttribute?.('aria-pressed') === 'true')
        return null
      },
      querySelectorAll: (sel) => {
        const res = []
        walk(el, (n) => {
          if (sel === '[data-i18n]' && n.dataset?.i18n) res.push(n)
          else if (sel === '[data-i18n-aria]' && n.dataset?.i18nAria) res.push(n)
          else if (sel === '[data-i18n-placeholder]' && n.dataset?.i18nPlaceholder) res.push(n)
        })
        return res
      },
      showModal: () => { el.open = true },
      close: (rv = '') => { el.open = false; el.returnValue = rv; el.dispatchEvent({ type: 'close' }) },
      reportValidity: () => true,
    }
    el.classList = makeClassList(el)
    if (id) byId.set(id, el)
    return el
  }

  function walk(node, fn) {
    fn(node)
    for (const child of node.children ?? []) {
      if (child.nodeType !== 3) walk(child, fn)
    }
  }
  function findFirst(node, pred) {
    let hit = null
    walk(node, (n) => { if (!hit && pred(n)) hit = n })
    return hit
  }

  const mainEl = makeElement('main')
  mainEl.dataset.version = '2.0.0'
  for (const id of [
    'project-name-btn', 'project-name', 'project-full-path-box', 'project-full-path', 'copy-project-path',
    'language', 'display-mode-toggle', 'refresh', 'status', 'initialize-chat',
    'tab-auth', 'tab-hosts', 'tab-sessions', 'page-auth', 'page-hosts', 'page-sessions',
    'auth-pending-banner', 'auth-summary', 'auth-empty-onboarding', 'auth-go-hosts', 'auth-search', 'auth-host-list',
    'auth-diff-bar', 'auth-diff-text', 'auth-review', 'auth-save', 'auth-discard',
    'hosts-list-view', 'hosts-openssh-view', 'hosts-draft-view', 'hosts-search', 'hosts-library-list',
    'host-new-btn', 'host-openssh-btn', 'openssh-path-input', 'openssh-inspect-btn',
    'openssh-preview-list', 'openssh-native-btn', 'openssh-back-btn',
    'host-draft-form', 'draft-name', 'draft-host', 'draft-port', 'draft-user', 'draft-auth', 'draft-back-btn',
    'sessions-pending-banner', 'sessions-no-auth-box', 'sessions-auth-go', 'sessions-connect-box',
    'hosts', 'connect-sftp', 'connect', 'connect-new', 'sessions-list',
    'session-workspace', 'workspace-session-title', 'workspace-session-cap', 'toggle-terminal', 'close',
    'terminal-panel', 'terminal', 'files', 'files-disabled-gate', 'files-workspace', 'open-sftp-session',
    'show-terminal', 'show-files', 'files-status',
    'upload-file', 'download-file', 'remote-preview', 'remote-new', 'remote-rename', 'remote-delete', 'cancel-transfer',
    'file-dialog', 'file-dialog-text', 'file-dialog-name-label', 'file-dialog-name', 'file-dialog-preview',
    'file-dialog-cancel', 'file-dialog-confirm',
    'pane-switch-local', 'pane-switch-remote', 'file-panes',
    'local-pane', 'local-go', 'local-path', 'local-list', 'local-up', 'local-more',
    'remote-pane', 'remote-go', 'remote-path', 'remote-list', 'remote-up', 'remote-more',
  ]) {
    const tag = id.includes('search') || id.includes('-path') && !id.includes('box') && !id.includes('full-path')
      ? 'input' : id === 'hosts' || id === 'language' || id === 'draft-auth' ? 'select' : 'div'
    const node = makeElement(tag, id)
    if (id === 'connect-sftp') node.checked = true
    if (id === 'auth-empty-onboarding') node.append(makeElement('p'))
    mainEl.append(node)
  }
  byId.get('language').add({ value: 'auto', text: 'Auto' })
  byId.get('language').add({ value: 'zh-CN', text: '中文' })
  byId.get('language').add({ value: 'en', text: 'English' })
  byId.get('draft-auth').add({ value: 'key', text: 'Key' })
  byId.get('draft-auth').add({ value: 'password', text: 'Password' })

  const termLog = { writes: [], resets: 0 }
  class FakeTerminal {
    constructor() { this.options = {}; this.cols = 80; this.rows = 24; this._onData = null }
    loadAddon() {}
    open() {}
    focus() {}
    reset() { termLog.resets++ }
    write(txt) { termLog.writes.push(txt) }
    onData(fn) { this._onData = fn }
  }
  class FakeFitAddon { fit() {} }

  const posted = []
  const parent = { postMessage: (msg) => posted.push(JSON.parse(JSON.stringify(msg))) }
  const docEl = { lang: 'en', dataset: {}, style: { setProperty: () => {} } }
  const document = {
    visibilityState: 'visible',
    documentElement: docEl,
    getElementById: (id) => byId.get(id) ?? null,
    querySelector: (sel) => sel === 'main' ? mainEl : null,
    createElement: (tag) => makeElement(tag),
    createTreeWalker: () => ({ nextNode: () => null }),
    addEventListener: (type, fn) => {
      if (!docListeners.has(type)) docListeners.set(type, [])
      docListeners.get(type).push(fn)
    },
  }
  const windowObj = {
    parent,
    Terminal: FakeTerminal,
    FitAddon: { FitAddon: FakeFitAddon },
    addEventListener: (type, fn) => {
      if (!windowListeners.has(type)) windowListeners.set(type, [])
      windowListeners.get(type).push(fn)
    },
    dispatchEvent: (ev) => {
      for (const fn of windowListeners.get(ev.type) ?? []) fn(ev)
      return true
    },
  }

  return {
    byId,
    posted,
    termLog,
    sendFromParent(msg) {
      for (const fn of windowListeners.get('message') ?? []) {
        fn({ source: parent, data: { jsonrpc: '2.0', ...msg } })
      }
    },
    triggerVisible() {
      document.visibilityState = 'visible'
      for (const fn of docListeners.get('visibilitychange') ?? []) fn()
    },
    context: {
      window: windowObj,
      document,
      navigator: { language: 'zh-CN', clipboard: { writeText: async () => {} } },
      Event: class { constructor(type) { this.type = type } },
      CustomEvent: class { constructor(type, init = {}) { this.type = type; this.detail = init.detail } },
      Option: class { constructor(text, value) { this.text = text; this.value = value } },
      NodeFilter: { SHOW_TEXT: 4 },
      ResizeObserver: class { observe() {} },
      setTimeout,
      clearTimeout,
      setInterval: () => 1,
      clearInterval,
      URL,
    },
  }
}

test('workbench enforces 3-page defaults, project switch wipe, stale drops, SFTP gate, and IME safety', async () => {
  const [localeSrc, bridgeSrc, filesSrc, terminalSrc] = await Promise.all([
    readFile(new URL('locale.js', rootUrl), 'utf8'),
    readFile(new URL('bridge.js', rootUrl), 'utf8'),
    readFile(new URL('files.js', rootUrl), 'utf8'),
    readFile(new URL('terminal.js', rootUrl), 'utf8'),
  ])

  const env = createMockEnvironment()
  const { byId, posted, sendFromParent, termLog, context } = env
  for (const src of [localeSrc, bridgeSrc, filesSrc, terminalSrc]) {
    runInNewContext(src, context)
  }

  // Handshake -> ui/initialize
  const initReq = posted.shift()
  assert.equal(initReq.method, 'ui/initialize')
  sendFromParent({
    id: initReq.id,
    result: {
      hostContext: { locale: 'zh-CN', theme: 'dark', availableDisplayModes: ['inline', 'fullscreen'], displayMode: 'fullscreen' },
      hostCapabilities: { message: { text: {} } },
    },
  })
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(posted.shift().method, 'ui/notifications/initialized')

  // First snapshot: Zero-grant Project C -> lands on Project Auth page
  const snap1Req = posted.shift()
  assert.equal(snap1Req.params.name, 'workbench_snapshot')
  const hostsInLib = [
    { id: 'h1', name: 'Alpha', host: '10.0.0.1', port: 22, username: 'u', authMethod: 'key', trusted: true, grantsCount: 1, endpointVersion: 1, grantedToCurrent: false },
    { id: 'h2', name: 'Beta', host: '10.0.0.2', port: 2222, username: 'u', authMethod: 'password', trusted: false, grantsCount: 0, endpointVersion: 1, grantedToCurrent: false },
  ]
  sendFromParent({
    id: snap1Req.id,
    result: {
      structuredContent: {
        status: 'OK', projectRoot: 'E:\\wt1\\app', projectName: 'app', grantToken: 'tok-c',
        hosts: hostsInLib, pendingFingerprints: [], sessions: [], uiPreferences: { language: 'auto' },
      },
    },
  })
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(byId.get('page-auth').hidden, false, 'Zero-grant project must default to Project Access')
  assert.equal(byId.get('page-sessions').hidden, true)
  assert.equal(byId.get('sessions-no-auth-box').hidden, false)

  byId.get('tab-hosts').click()
  byId.get('hosts-library-list').children[0].children[1].children[0].click()
  const testReq = posted.shift()
  assert.equal(testReq.params.name, 'inspect_host_connection')
  assert.equal(byId.get('hosts-library-list').children[0].children[2].children[0].getAttribute('role'), 'status')
  sendFromParent({
    id: testReq.id,
    result: { structuredContent: { status: 'HOST_KEY_CHANGED', authorized: false, fingerprint: 'observed', previousFingerprint: 'pinned' } },
  })
  await new Promise((r) => setTimeout(r, 10))
  const resultPanel = byId.get('hosts-library-list').children[0].children[2]
  assert.match(resultPanel.children[1].textContent, /observed/)
  assert.match(resultPanel.children[2].textContent, /pinned/)
  assert.equal(posted.length, 0, 'Checking the host must not launch the Windows dialog')
  byId.get('tab-auth').click()

  // Check h1 checkbox -> diff bar shows +1 -> click Save -> calls workbench_action(save_grants)
  const checkboxes = []
  for (const card of byId.get('auth-host-list').children) {
    checkboxes.push(card.children[0].children[0])
  }
  checkboxes[0].checked = true
  checkboxes[0].dispatchEvent({ type: 'change' })
  assert.equal(byId.get('auth-diff-bar').hidden, false)
  assert.match(byId.get('auth-review').children[0].textContent, /Alpha/)
  byId.get('auth-save').click()
  const saveReq = posted.shift()
  assert.equal(saveReq.params.name, 'workbench_action')
  assert.equal(saveReq.params.arguments.action, 'save_grants')
  assert.deepEqual(saveReq.params.arguments.grantHostIds, ['h1'])

  // Simulate GRANT_CONFLICT refreshing state cleanly
  sendFromParent({
    id: saveReq.id,
    result: { isError: true, structuredContent: { status: 'GRANT_CONFLICT' } },
  })
  await new Promise((r) => setTimeout(r, 10))
  const conflictReload = posted.shift()
  assert.equal(conflictReload.params.name, 'workbench_snapshot')

  // Return Authorized same-name worktree w2/app (same projectName 'app', DIFFERENT projectRoot!) -> clears & lands on sessions
  sendFromParent({
    id: conflictReload.id,
    result: {
      structuredContent: {
        status: 'OK', projectRoot: 'E:\\wt2\\app', projectName: 'app', grantToken: 'tok-w2',
        hosts: [{ ...hostsInLib[0], grantedToCurrent: true }, hostsInLib[1]],
        pendingFingerprints: [],
        sessions: [{ id: 's-term', hostId: 'h1', state: 'connected', sftp: false, terminal: 'open' }],
        uiPreferences: { language: 'auto' },
      },
    },
  })
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(byId.get('page-sessions').hidden, false, 'Authorized project must default to Tunnel Sessions')
  assert.equal(byId.get('auth-diff-bar').hidden, true, 'Switching project must clear old auth diff')

  // Enter terminal-only session s-term and click Files -> shows SFTP disabled gate!
  const sessionCards = byId.get('sessions-list').children
  const enterBtn = sessionCards[0].children[1].children[0]
  enterBtn.click()
  const readTermReq = posted.shift()
  assert.equal(readTermReq.params.name, 'read_session')
  const resetsBeforeCollapse = termLog.resets
  const toggleTerminal = byId.get('toggle-terminal')
  toggleTerminal.click()
  assert.equal(byId.get('terminal').hidden, true)
  assert.equal(toggleTerminal.getAttribute('aria-expanded'), 'false')
  toggleTerminal.click()
  assert.equal(byId.get('terminal').hidden, false)
  assert.equal(toggleTerminal.getAttribute('aria-expanded'), 'true')
  assert.equal(termLog.resets, resetsBeforeCollapse)
  assert.equal(posted.length, 0, 'Folding does not close or recreate the terminal')
  byId.get('show-files').click()
  assert.equal(byId.get('files').hidden, false)
  assert.equal(byId.get('files-disabled-gate').hidden, false)
  assert.equal(byId.get('files-workspace').hidden, true)

  // Clicking "Open SFTP-Enabled Session" creates/reuses with sftp: true
  byId.get('open-sftp-session').click()
  const openSftpReq = posted.shift()
  assert.equal(openSftpReq.params.name, 'create_session')
  assert.deepEqual(openSftpReq.params.arguments, { hostId: 'h1', mode: 'reuse', sftp: true })

  // Chinese IME composition guard on remote path input must ignore Enter while composing
  const callsBeforeIme = posted.length
  let imePrevented = false
  byId.get('remote-path').dispatchEvent({
    type: 'keydown', key: 'Enter', isComposing: true, keyCode: 229, preventDefault: () => { imePrevented = true },
  })
  assert.equal(imePrevented, false)
  assert.equal(posted.length, callsBeforeIme)
  sendFromParent({
    id: readTermReq.id,
    result: { structuredContent: { state: 'connected', terminal: 'exited', cursor: 1 } },
  })

  // Keyboard navigation across tablist (sessions -> ArrowLeft -> hosts -> ArrowLeft -> auth)
  byId.get('tab-sessions').dispatchEvent({ type: 'keydown', key: 'ArrowLeft', preventDefault: () => {} })
  assert.equal(byId.get('page-hosts').hidden, false)
  byId.get('tab-hosts').dispatchEvent({ type: 'keydown', key: 'ArrowLeft', preventDefault: () => {} })
  assert.equal(byId.get('page-auth').hidden, false)

  // Complete openSftpReq synchronously just to observe clean switch; simulate stale refresh dropped
  const resetsBefore = termLog.resets
  byId.get('refresh').click()
  const reqOld = posted.find((m) => m.params?.name === 'workbench_snapshot')
  assert.ok(reqOld)
  byId.get('refresh').click()
  const reqNew = posted.at(-1)
  assert.notEqual(reqOld.id, reqNew.id)
  // Respond with newest snapshot pointing to Project B, THEN respond late with reqOld pointing to Project A
  sendFromParent({
    id: reqNew.id,
    result: {
      structuredContent: {
        status: 'OK', projectRoot: 'E:\\proj-B', projectName: 'proj-B', grantToken: 'tok-b',
        hosts: [], pendingFingerprints: [], sessions: [], uiPreferences: { language: 'zh-CN' },
      },
    },
  })
  await new Promise((r) => setTimeout(r, 10))
  sendFromParent({
    id: reqOld.id,
    result: {
      structuredContent: {
        status: 'OK', projectRoot: 'E:\\wt2\\app', projectName: 'app', grantToken: 'tok-w2',
        hosts: hostsInLib, pendingFingerprints: [], sessions: [], uiPreferences: { language: 'auto' },
      },
    },
  })
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(byId.get('project-full-path').textContent, 'E:\\proj-B', 'Stale snapshot must never overwrite newer project')
  assert.ok(termLog.resets > resetsBefore)
  sendFromParent({ id: openSftpReq.id, result: { structuredContent: { id: 's-sftp' } } })
})
