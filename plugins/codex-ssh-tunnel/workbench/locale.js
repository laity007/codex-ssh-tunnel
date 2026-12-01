(() => {
  const chinese = {
    'SSH Workbench': 'SSH 工作台', Refresh: '刷新', Host: '主机', Session: '会话', Connect: '连接',
    'Close session': '关闭会话', 'Connecting to Codex…': '正在连接 Codex…', Terminal: '终端', Files: '文件',
    'Workspace views': '工作台视图', 'Shared SSH terminal': '共享 SSH 终端', 'File transfer': '文件传输',
    'Project files': '项目文件', 'Remote files': '远端文件', 'Project path': '项目路径', 'Remote path': '远端路径',
    'Parent project folder': '上一级项目目录', 'Parent remote folder': '上一级远端目录', Go: '打开', More: '更多',
    'Upload →': '上传 →', '← Download': '← 下载', 'Preview text': '预览文本', 'New remote folder': '新建远端目录',
    Rename: '重命名', Delete: '删除', 'Cancel transfer': '取消传输', Name: '名称', Cancel: '取消', Confirm: '确认',
    Language: '语言', 'Select a host': '选择主机', 'Select a session': '选择会话',
    'Project: {0}': '项目：{0}',
    'Select a host or an existing session.': '请选择主机或已有会话。', 'This project has no authorized hosts.': '此项目暂无获准主机。',
    'Open the local SSH manager to save a host and grant this project access.': '请打开本机 SSH 管理器保存主机并给此项目授权。',
    'Open a saved local Codex project chat, then refresh.': '请打开已保存的本机 Codex 项目聊天并刷新。',
    'Initialize this chat': '初始化此聊天',
    'This project chat has no saved message yet. Initialize it to find the authorized hosts.': '此项目聊天还没有已保存的消息。初始化后即可加载获准主机。',
    'Open SSH Workbench beside a local project chat.': '请在本机项目聊天旁打开 SSH 工作台。',
    'List this project’s authorized SSH hosts.': '请列出本项目获准访问的 SSH 主机。',
    'Send “List this project’s authorized SSH hosts” in this chat, then refresh the workbench.': '请在当前聊天发送「列出本项目获准访问的 SSH 主机」，再刷新工作台。',
    'The message was sent. Refresh when it appears in the chat.': '消息已发送。它出现在聊天里后，请刷新工作台。',
    'Open the local SSH manager to verify the host fingerprint.': '请在本机 SSH 管理器中核对主机指纹。',
    'The host key changed. Review it in the local SSH manager.': '主机密钥已变更，请在本机 SSH 管理器中复核。',
    'This project cannot access the selected host.': '此项目无权访问所选主机。',
    'Connection refused. Check that the SSH server is running on the selected port.': '连接被拒绝。请检查 SSH 服务是否正在所选端口上运行。',
    'The SSH connection timed out. Check the host address, port and network connection.': 'SSH 连接超时。请检查主机地址、端口和网络连接。',
    'Could not connect to the SSH host. Check the address, port and network connection.': '无法连接 SSH 主机。请检查地址、端口和网络连接。',
    'The SSH connection closed before it was ready.': 'SSH 连接在建立前已关闭。',
    'SSH authentication failed. Check the username and credential in the local SSH manager.': 'SSH 认证失败。请在本机 SSH 管理器中核对用户名与凭据。',
    'The SSH private key file could not be read. Check its path in the local SSH manager.': '无法读取 SSH 私钥文件。请在本机 SSH 管理器中核对文件路径。',
    'Windows could not unlock the local SSH data. Try again in the account that saved it.': 'Windows 无法解锁本机 SSH 数据。请在保存该数据的 Windows 账户中重试。',
    'The session has closed or access changed.': '会话已关闭或访问权限已变更。',
    'The remote shell exited. Open another session to start a shell.': '远端 shell 已退出，请建立新会话。',
    'The local SSH service did not start. Check the plugin installation.': '本机 SSH 服务启动失败，请检查插件安装。',
    'The chat host did not complete the request.': '聊天宿主未完成请求。',
    'The SSH tool did not return data.': 'SSH 工具未返回数据。',
    '[Reconnected. A new shell has started.]': '[已重连，启动了新的 shell。]',
    '[Older terminal output was discarded.]': '[旧终端输出已被丢弃。]',
    'Remote shell exited.': '远端 shell 已退出。', Connected: '已连接', 'Connecting…': '正在连接…',
    'Reconnecting…': '正在重连…', Disconnected: '已断开', connected: '已连接', connecting: '正在连接',
    reconnecting: '正在重连', disconnected: '已断开', closed: '已关闭', running: '传输中', cancelling: '正在取消',
    completed: '已完成', cancelled: '已取消', failed: '失败', '{0} bytes': '{0} 字节',
    'Upload to {0}?': '上传到 {0}？', 'Download to {0}?': '下载到 {0}？', 'Replace {0}?': '替换 {0}？',
    'The remote destination may contain partial data.': '远端目标可能包含部分数据。',
    'The file transfer is no longer available. Refresh the destination before retrying.': '传输记录已失效，请刷新目标目录后重试。',
    'Preview truncated': '预览已截断', 'Delete {0}?': '删除 {0}？', 'Create a remote folder': '新建远端目录',
    'Rename {0}': '重命名 {0}', 'Enter a single file or folder name.': '请输入单个文件名或目录名。',
    HOST_PROJECT_CHANGED: '当前聊天已切换项目。', SFTP_NOT_FOUND: '远端文件不存在。',
    SFTP_PERMISSION_DENIED: '远端访问被拒绝。', SFTP_TIMEOUT: 'SFTP 操作超时。',
    SFTP_CANCELLED: '已取消文件传输。', SFTP_TARGET_EXISTS: '远端目标已存在。',
    SFTP_TARGET_BUSY: '另一项传输正在写入同一目标。',
    LOCAL_TARGET_EXISTS: '项目内目标已存在。', LOCAL_PATH_OUTSIDE_PROJECT: '本地路径必须位于当前项目内。',
    LOCAL_LINK_UNSUPPORTED: '该项目路径包含链接或 junction。',
  }
  let language = 'en'
  let originals
  const picker = document.getElementById('language')
  function translate(value, ...args) {
    const translated = language === 'zh' && Object.hasOwn(chinese, value) ? chinese[value] : value
    return String(translated).replace(/\{(\d+)\}/g, (part, index) => args[index] ?? part)
  }
  function setLanguage(value, notify = false) {
    language = /^zh(?:-|$)/i.test(value ?? '') ? 'zh' : 'en'
    picker.value = language
    document.documentElement.lang = language === 'zh' ? 'zh-CN' : 'en'
    if (!originals) {
      originals = []
      const walker = document.createTreeWalker(document.querySelector('main'), NodeFilter.SHOW_TEXT)
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const key = node.nodeValue.trim()
        if (Object.hasOwn(chinese, key)) originals.push({ key, node })
      }
      for (const node of document.querySelectorAll('[aria-label]')) {
        const key = node.getAttribute('aria-label')
        if (Object.hasOwn(chinese, key)) originals.push({ key, node, aria: true })
      }
    }
    for (const original of originals) {
      const value = translate(original.key)
      if (original.aria) original.node.setAttribute('aria-label', value)
      else original.node.nodeValue = value
    }
    if (notify) window.dispatchEvent(new Event('ssh-language-change'))
  }
  picker.addEventListener('change', () => setLanguage(picker.value, true))
  window.sshWorkbenchLocale = { translate, setLanguage }
})()
