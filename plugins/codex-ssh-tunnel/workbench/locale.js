(() => {
  const chinese = {
    'SSH Workbench': 'SSH 工作台',
    Refresh: '刷新',
    Language: '语言',
    'Auto': '跟随宿主',
    'Local Manager': '本机管理器',
    Expand: '展开全屏',
    Restore: '还原内嵌',
    'Connecting to Codex…': '正在连接 Codex…',
    'Project: {0}': '项目：{0}',
    'No active project': '未绑定项目',
    'Show full path': '展开完整路径',
    'Hide full path': '收起完整路径',
    'Copy': '复制',
    'Copied': '已复制',

    // Navigation & Pages
    'Project Access': '项目授权',
    'Host Library': '主机库',
    'Tunnel Sessions': '隧道会话',
    'Primary navigation': '工作台主导航',

    // Unsaved / Error States
    'Initialize this chat': '初始化此聊天',
    'This project chat has no saved message yet. Initialize it to find the authorized hosts.': '此项目聊天还没有已保存的消息。发送一条消息初始化后即可加载项目状态。',
    'Open SSH Workbench beside a local project chat.': '请在本机项目聊天旁打开 SSH 工作台。',
    'Open a saved local Codex project chat, then refresh.': '请打开已保存的本机 Codex 项目聊天并刷新。',
    'Open the local SSH manager to save a host and grant this project access.': '本机主机库暂不可用，请检查本机管理器。',
    'List this project’s authorized SSH hosts.': '请列出本项目获准访问的 SSH 主机。',
    'Send “List this project’s authorized SSH hosts” in this chat, then refresh the workbench.': '请在当前聊天发送「列出本项目获准访问的 SSH 主机」，再刷新工作台。',
    'The message was sent. Refresh when it appears in the chat.': '消息已发送。它出现在聊天里后，请刷新工作台。',
    'Active Codex chat switched to another project.': '当前聊天已切换项目，页面已重新加载。',
    'Workspace views': '工作台视图',

    // Page 1: Project Access
    'Search hosts…': '搜索主机别名、地址或用户名…',
    'Authorized for current project: {0}': '当前项目已授权：{0} 台',
    'Total saved hosts: {0}': '主机库总计：{0} 台',
    'No hosts in library yet.': '主机库中还没有已保存的主机。',
    'This project has no authorized hosts yet. Check hosts below and save, or create/import in Host Library.': '此项目尚未授权任何 SSH 主机。可直接在下方勾选主机并保存，或前往「主机库」新建/导入。',
    'Go to Host Library': '前往主机库',
    'No matching hosts.': '没有匹配的主机。',
    'Authorized': '当前项目已授权',
    'Unauthorized': '未授权给此项目',
    'Granted to {0} project(s)': '已授权给 {0} 个项目',
    'Fingerprint trusted': '已信任指纹',
    'Fingerprint pending review': '指纹待首次核对',
    'Key file': '私钥',
    'Password': '密码',
    'Pending changes: +{0} grant · -{1} revoke': '待保存变更：新增 {0} · 撤销 {1}',
    'Confirm Grants in Windows': '在 Windows 中确认授权',
    'Grant access: {0}': '新增授权：{0}',
    'Revoke access: {0}': '撤销授权：{0}',
    'Discard': '放弃修改',
    'Confirming in native window…': '请在弹出的本机可信窗口中确认…',
    'Project grants updated.': '项目授权已更新。',
    'Action cancelled in native confirmation window.': '已在本机确认窗口中取消操作。',
    'Data changed elsewhere before save. State refreshed — please review and retry.': '检测到并发修改冲突，已自动刷新最新状态，请复核后重试。',
    'Pending host key verifications require attention:': '当前项目有待核对的主机指纹：',
    'Verify Fingerprint': '本机核对指纹',

    // Page 2: Host Library
    'New Host': '新建主机',
    'Import OpenSSH': '从 OpenSSH 导入',
    'Back to Host List': '← 返回主机列表',
    'OpenSSH Config Preview': 'OpenSSH 配置预览',
    'Default config path (~/.ssh/config)': '默认配置文件（~/.ssh/config）',
    'Inspect Path': '读取预览',
    'Confirm Import in Native Window': '在本机窗口核对并导入',
    'No ~/.ssh/config file found on this machine, or no literal Host entries present.': '未找到默认 OpenSSH 配置文件，或其中无可用独立主机项。',
    'Already saved (matching endpoint or alias)': '库中已有同名或同端点主机',
    'Warnings: {0}': '需复核项：{0}',
    'Create Host Draft': '新建主机（草稿与本机确认）',
    'Continue in Trusted Window…': '前往本机安全窗口选私钥/填凭据并保存…',
    'Name (Alias)': '主机别名',
    'Host / IP': '主机地址 / IP',
    'Port': '端口',
    'SSH Username': 'SSH 用户名',
    'Auth Method': '认证方式',
    'Draft stays local until you enter private key / password in the trusted Windows window.': '侧栏仅暂存基础信息；私钥选择、密码输入和保存确认均在本机受信窗口完成。',
    'Test Connection': '测试连接',
    'Testing SSH connection…': '正在测试 SSH 连接…',
    'SSH login verified.': 'SSH 登录验证成功。',
    'SSH server reachable. Login requires project access or confirmation in Windows.': 'SSH 服务可达。登录验证需要项目授权，或在 Windows 中确认。',
    'Host key changed. Verify the fingerprint before signing in.': '主机指纹已变化，请核对后再登录。',
    'First connection. Verify the fingerprint before signing in.': '首次连接，请核对主机指纹后再登录。',
    'Observed key: {0}': '本次指纹：{0}',
    'Saved key: {0}': '原指纹：{0}',
    'Verify host key in Windows': '在 Windows 中核对指纹',
    'Verify login in Windows': '在 Windows 中验证登录',
    'Hide test result': '收起测试结果',
    'Edit': '编辑',
    'Delete': '删除',
    'Test succeeded (0 grants, 0 sessions left).': '测试登录成功（未增加授权，未保留会话）。',
    'Host key trusted during test & login succeeded.': '已在本机核对信任指纹并完成登录测试。',
    'Host updated.': '主机配置已更新。',
    'Host created.': '主机已创建。',
    'Host created and granted to current project.': '主机已创建并授权给当前项目。',
    'Host deleted.': '主机已删除。',
    'Imported {0} host(s).': '已导入 {0} 台主机。',

    // Page 3: Tunnel Sessions
    'Connectable Hosts': '可连接主机',
    'No authorized hosts in this project yet.': '当前项目还没有获准连接的 SSH 主机。',
    'Authorize Hosts': '去授权主机',
    'Host': '主机',
    'Select a host': '选择主机',
    'Enable SFTP': '启用 SFTP',
    'Connect (Reuse if matching)': '连接（优先复用）',
    'Open New Session': '另开新会话',
    'Active Sessions': '活动会话',
    'No active sessions in this project.': '当前项目暂无活动 SSH 会话。',
    'Terminal + SFTP': '终端 + SFTP',
    'Terminal Only': '仅终端',
    'Switch': '进入',
    'Close session': '关闭会话',
    'Collapse terminal': '折叠终端',
    'Expand terminal': '展开终端',
    'Session: {0}': '会话：{0}',
    'Terminal': '终端',
    'Files': '文件',
    'Shared SSH terminal': '共享 SSH 终端',
    'File transfer': '文件传输',
    'Connecting…': '正在连接…',
    'Connected': '已连接',
    'Reconnecting…': '正在重连…',
    'Disconnected': '已断开',
    connected: '已连接',
    connecting: '正在连接',
    reconnecting: '正在重连',
    disconnected: '已断开',
    closed: '已关闭',

    // SFTP Gate & Files
    'SFTP is disabled for this session': '此会话未启用 SFTP',
    'This session was opened in terminal-only mode. Your shell remains active; open or reuse an SFTP-enabled session to transfer files.': '当前会话在创建时未勾选「启用 SFTP」，因此无法浏览或传输文件。原终端会继续保持运行，你可以打开支持 SFTP 的会话。',
    'Open SFTP-Enabled Session': '打开支持 SFTP 的会话',
    'Project files': '项目文件',
    'Remote files': '远端文件',
    'Project path': '项目路径',
    'Remote path': '远端路径',
    'Parent project folder': '上一级项目目录',
    'Parent remote folder': '上一级远端目录',
    Go: '打开',
    More: '加载更多',
    'Upload →': '上传 →',
    '← Download': '← 下载',
    'Preview text': '预览文本',
    'New remote folder': '新建远端目录',
    Rename: '重命名',
    'Cancel transfer': '取消传输',
    Name: '名称',
    Cancel: '取消',
    Confirm: '确认',
    running: '传输中',
    cancelling: '正在取消',
    completed: '已完成',
    cancelled: '已取消',
    failed: '失败',
    '{0} bytes': '{0} 字节',
    'Upload from project “{0}” to remote “{1}”?': '确认上传？\n来源（本项目）：{0}\n目标（远端）：{1}',
    'Download from remote “{0}” to project “{1}”?': '确认下载？\n来源（远端）：{0}\n目标（本项目）：{1}',
    'Replace existing file “{0}”?': '目标已存在：{0}。是否确认覆盖？',
    'The remote destination may contain partial data.': '远端目标可能包含部分写入数据。',
    'The file transfer is no longer available. Refresh the destination before retrying.': '传输记录已失效或因项目切换/撤权而中止，请刷新目标目录后重试。',
    'Preview truncated': '预览已截断',
    'Delete {0}?': '确认删除远端项 {0}？',
    'Create a remote folder': '新建远端目录',
    'Rename {0}': '重命名 {0}',
    'Enter a single file or folder name.': '请输入单个文件名或目录名。',
    '[Reconnected. A new shell has started.]': '[已重连，启动了新的 shell。]',
    '[Older terminal output was discarded.]': '[旧终端输出已被丢弃。]',
    'Remote shell exited.': '远端 shell 已退出。',

    // Error codes
    HOST_KEY_UNCONFIRMED: '首次连接此主机，请先在「主机库」或授权窗口中核对 SHA-256 指纹。',
    HOST_KEY_CHANGED: '主机指纹已变更，请在本机安全窗口重新核对后继续。',
    HOST_NOT_AUTHORIZED: '当前项目无权访问此主机（授权可能已被撤销）。',
    GRANT_CONFLICT: '检测到项目授权在其他窗口发生变更，已刷新最新状态。',
    HOST_CONFLICT: '主机配置在其他窗口已更新，已刷新最新状态。',
    HOST_PROJECT_CHANGED: '检测到聊天已切换项目，操作已中止并清场重加载。',
    SFTP_DISABLED: '此会话未启用 SFTP。',
    SSH_SESSION_CAPABILITY_MISMATCH: '已有连接存在，但其 SFTP 能力与请求不匹配。',
    SSH_SESSION_NOT_FOUND: '会话已关闭或访问权限已撤销。',
    SSH_TERMINAL_EXITED: '远端 shell 已退出，请新建会话。',
    SSH_CONNECTION_REFUSED: 'SSH 连接被拒绝，请检查远端服务与端口。',
    SSH_CONNECTION_TIMEOUT: 'SSH 连接超时，请检查地址、端口和网络。',
    SSH_CONNECTION_FAILED: '无法连接 SSH 主机，请检查地址与网络。',
    SSH_CONNECTION_CLOSED: 'SSH 连接在就绪前意外关闭。',
    SSH_AUTHENTICATION_FAILED: 'SSH 认证失败，请在本机管理器核对用户名与凭据。',
    SSH_IDENTITY_FILE_UNAVAILABLE: '无法读取私钥文件，请核对本机路径权限。',
    SECRET_UNAVAILABLE: 'Windows 无法解锁已保存的凭据，请在原账户中重新录入。',
    NATIVE_MANAGER_UNAVAILABLE: '本机安全确认窗口在当前系统环境不可用。',
    BROKER_STARTUP_FAILED: '本机 SSH 后台服务未能启动，请检查插件安装。',
    SFTP_NOT_FOUND: '远端文件不存在。',
    SFTP_PERMISSION_DENIED: '远端权限不足。',
    SFTP_TIMEOUT: 'SFTP 操作超时。',
    SFTP_CANCELLED: '文件传输已取消。',
    SFTP_TARGET_EXISTS: '远端目标已存在。',
    SFTP_TARGET_BUSY: '另一项传输正在写入同一目标。',
    LOCAL_TARGET_EXISTS: '本项目目标文件已存在。',
    LOCAL_PATH_OUTSIDE_PROJECT: '本地路径必须位于当前项目目录内。',
    LOCAL_LINK_UNSUPPORTED: '不允许跨越符号链接或 junction。',
    'The chat host did not complete the request.': '聊天宿主未完成请求或超时。',
    'The SSH tool did not return data.': 'SSH 工具未返回有效数据。',
  }

  let preference = 'auto'
  let effective = 'en'
  const originals = new WeakMap()

  function detectEffective(pref, hostLocale) {
    if (pref === 'zh-CN' || pref === 'zh') return 'zh'
    if (pref === 'en') return 'en'
    return /^zh(?:-|$)/i.test(hostLocale || navigator.language || '') ? 'zh' : 'en'
  }

  function translate(value, ...args) {
    const key = String(value ?? '')
    const text = effective === 'zh' && Object.hasOwn(chinese, key) ? chinese[key] : key
    return String(text).replace(/\{(\d+)\}/g, (part, idx) => args[idx] ?? part)
  }

  function applyStaticDom() {
    const root = document.querySelector('main')
    if (!root) return
    for (const el of root.querySelectorAll('[data-i18n]')) {
      const key = el.dataset.i18n
      el.textContent = translate(key)
    }
    for (const el of root.querySelectorAll('[data-i18n-aria]')) {
      el.setAttribute('aria-label', translate(el.dataset.i18nAria))
    }
    for (const el of root.querySelectorAll('[data-i18n-placeholder]')) {
      el.setAttribute('placeholder', translate(el.dataset.i18nPlaceholder))
    }
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement
      if (!parent || parent.closest('[data-no-auto-i18n]') || parent.hasAttribute('data-i18n')) continue
      let key = originals.get(node)
      if (key === undefined) {
        const trimmed = node.nodeValue.trim()
        if (!trimmed || !Object.hasOwn(chinese, trimmed)) continue
        key = trimmed
        originals.set(node, key)
      }
      node.nodeValue = translate(key)
    }
  }

  function setLanguage(pref, { hostLocale = '', notify = false } = {}) {
    preference = pref || 'auto'
    effective = detectEffective(preference, hostLocale)
    document.documentElement.lang = effective === 'zh' ? 'zh-CN' : 'en'
    const picker = document.getElementById('language')
    if (picker && picker.value !== preference) picker.value = preference
    applyStaticDom()
    if (notify) window.dispatchEvent(new CustomEvent('ssh-language-change', { detail: { preference, effective } }))
  }

  window.sshWorkbenchLocale = {
    translate,
    setLanguage,
    applyStaticDom,
    getEffective: () => effective,
    getPreference: () => preference,
  }
})()
