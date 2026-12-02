# `codex-ssh-tunnel` V2.0.1 交付与验收记录

> 基线与版本：`2.0.1`（`package.json` / `package-lock.json` / `plugins/codex-ssh-tunnel/.codex-plugin/plugin.json`） · SQLite 保持 `user_version = 2`（方案 A） · 架构路线：兼容路径 B（侧栏全库预览 + 本机可信窗口确认写入）

---

## 1. 已完成的改造摘要（P1–P4）

| 模块 | 主要改动 | 对应文件 |
|---|---|---|
| **存储与并发控制（方案 A）** | 保留 `user_version = 2` 表约束；新增 `applyProjectGrants`、`listManagedSnapshot`、`projectGrantToken`、`confirmHostFingerprint`、`hostImpact`、`saveHost` 版本检查及 `settings` 语言偏好读写 | [host-store.mjs](../plugins/codex-ssh-tunnel/core/host-store.mjs) |
| **零授权主机测连** | 抽取共享握手逻辑 `connectSshTarget`，新增 `openManagedTestConnection`；`createManager` 内置 5 分钟一次性内存待确认记录（绑定 `hostId`、`endpointVersion`、`fingerprint` 与 `requestKey`），确认后立即重握手并保持 0 授权/0 会话 | [ssh-connection.mjs](../plugins/codex-ssh-tunnel/core/ssh-connection.mjs) · [manager.mjs](../plugins/codex-ssh-tunnel/core/manager.mjs) |
| **会话 `sftp` 能力开关** | `create_session` 增加可选 `sftp`（默认 `true`）；按 `(token, sftp)` 并发复用；`existing` 仅存在相反能力时返回 `SSH_SESSION_CAPABILITY_MISMATCH`；所有 SFTP 与异步传输入口统一拦截并返回 `SFTP_DISABLED` | [session-tools.mjs](../plugins/codex-ssh-tunnel/core/session-tools.mjs) · [session-registry.mjs](../plugins/codex-ssh-tunnel/core/session-registry.mjs) |
| **Broker 与应用内工具** | 新增 app-only 静默工具 `workbench_snapshot`（剥离原始指纹）、`inspect_host_connection`（测连与密钥交换检查）、`set_ui_preference`、`inspect_openssh_preview`、`workbench_action`（返回 `content: []`）；保持 17 个模型可见工具；在资源 `_meta['openai/ui']` 声明 `inline/fullscreen` | [workbench-tools.mjs](../plugins/codex-ssh-tunnel/core/workbench-tools.mjs) · [broker-operations.mjs](../plugins/codex-ssh-tunnel/core/broker-operations.mjs) · [server.mjs](../plugins/codex-ssh-tunnel/probe/server.mjs) |
| **本机受信确认/凭据窗口** | 新增按操作聚焦的 WPF 受信对话框（批量授权/撤权、主机新建/编辑/私钥选择/DPAPI 密码与影响提示、删除、OpenSSH 导入、零授权测连与指纹复核、会话指纹核对）；提交前经 `manager-stdio.mjs` 复核线程当前项目防串项目写入 | [native-dialog.ps1](../plugins/codex-ssh-tunnel/manager/native-dialog.ps1) · [native-dialog.mjs](../plugins/codex-ssh-tunnel/core/native-dialog.mjs) · [manager-stdio.mjs](../plugins/codex-ssh-tunnel/core/manager-stdio.mjs) |
| **三页侧栏工作台与切换清场** | 重构 `项目授权 ｜ 主机库 ｜ 隧道会话` 三页界面、智能默认页、展开完整路径、项目切换全量清场与单调序号防覆盖、`visibilitychange` + 2 秒前台轮询；授权页变更预览 (`#auth-review`)、长地址置于 `<label>` 外可单独复制；主机库内置只读测连与指纹变化对比；会话卡直达「终端 / 文件」且状态附带图标、支持折叠/展开终端 (`#toggle-terminal`)；仅终端 SFTP 门禁及 `320px` 窄屏双栏切换器；中文输入法 `isComposing` 守卫 | [workbench.html](../plugins/codex-ssh-tunnel/workbench/workbench.html) · [terminal.js](../plugins/codex-ssh-tunnel/workbench/terminal.js) · [files.js](../plugins/codex-ssh-tunnel/workbench/files.js) · [bridge.js](../plugins/codex-ssh-tunnel/workbench/bridge.js) · [locale.js](../plugins/codex-ssh-tunnel/workbench/locale.js) |
| **无 `PATH` 启动器与退出修复** | 新增共享运行时发现（自动探测常见 `node.exe`、`codex.exe` / WindowsApps / AppData / npm 全局 `@openai/codex`）；修复 [broker-service.mjs](../plugins/codex-ssh-tunnel/core/broker-service.mjs) 与 [codex-context.mjs](../plugins/codex-ssh-tunnel/core/codex-context.mjs) 升级停止超时（修复 V1 `app-server-probe.test.mjs:393` 失败） | [Resolve-Runtime.ps1](../plugins/codex-ssh-tunnel/manager/Resolve-Runtime.ps1) · [Install-Windows.ps1](../scripts/Install-Windows.ps1) · [Uninstall-Windows.ps1](../scripts/Uninstall-Windows.ps1) · [Open-Manager.ps1](../scripts/Open-Manager.ps1) |

---

## 2. 实证来源分层记录

### A. 自动化 / 沙盒 / 本机真实工具实证（已实测通过）

- **全套测试 (`node --test --test-concurrency=1 test/*.test.mjs`)**：**31 项用例（30 通过，0 失败，1 项 Linux-only 跳过）**
  - V1 宿主回归（真实 `codex.exe 0.171.0-alpha.13.2` App Server 隔离配置）：完整覆盖 SSH、SFTP、并发传输断点保护、升级替换停止旧 broker、回退与卸载（含此前 V1 基线失败的 [app-server-probe.test.mjs:393](../test/app-server-probe.test.mjs#L393) 通过）。
  - V2 场景端到端回归（[v2-scenarios-e2e.test.mjs](../test/v2-scenarios-e2e.test.mjs)）：验证规划第 6 节场景 1/3/4/5——`A(3) / B(1 重叠) / C(0)` 隔离与同项目双聊天共享、`inspect_host_connection` 对未授权/已授权主机密钥检查、传输入口中被撤权保留旧目标且不影响 B、修改端点重置指纹、以及伪造客户端参数拦截。
  - V2 存储与零授权测连（[v2-store-and-manager.test.mjs](../test/v2-store-and-manager.test.mjs)）：验证方案 A (`user_version = 2`)、并发 `GRANT_CONFLICT`/`HOST_CONFLICT`、零授权 SHA-256 测连与重放/过期/切项目作废、`manager-stdio.mjs` 通过编译的模拟 `codex.exe` 检验线程切目录写入拦截 (`HOST_PROJECT_CHANGED`)。
  - V2 `sftp` 能力与 Broker（[v2-sftp-capability.test.mjs](../test/v2-sftp-capability.test.mjs)）：验证 `sftp: false` 会话、`SFTP_DISABLED`、`SSH_SESSION_CAPABILITY_MISMATCH`、重连保留能力、`workbench_snapshot` 隔离及 17 个模型可见工具计数。
  - V2 UI 交互逻辑（[v2-workbench-ui.test.mjs](../test/v2-workbench-ui.test.mjs)）：验证零授权默认页、授权差异预览 (`#auth-review`)、主机库内联连接校验、终端折叠不中断会话 (`#toggle-terminal`)、同名 worktree 切项目全量清场、乱序晚返回丢弃、仅终端 SFTP 门禁按钮、`isComposing` 守卫与键盘 `tablist`。
  - Windows 实机 WPF 对话框与无 `PATH` 安装（[v2-windows-native.test.mjs](../test/v2-windows-native.test.mjs)）：在真实 PowerShell STA WPF 窗中跑通 `edit_host`（DPAPI）、零授权 `test_host` 指纹确认并登录、`save_grants`、`delete_host`、`import_openssh` 与 `review_fingerprint`；在剥离 `node`/`codex` 的干净 `$env:PATH` 下跑通 `Resolve-Runtime.ps1`、`Install-Windows.ps1` 与 `Uninstall-Windows.ps1`。
  - 无头 Chromium 响应式、键盘/IME 与对比度核验（[v2-browser-layout.test.mjs](../test/v2-browser-layout.test.mjs)）：在 `Chrome` 无头引擎下以 `320×760 (125% 缩放)`、`480×760`、`720×820` 遍历三页、仅终端门禁与窄屏文件切换器，实测 `scrollWidth <= innerWidth`、对比度 `>= 4.5:1`（暗/亮双主题）、点选端点文本不误触复选框、键盘方向键切页以及 `isComposing: true` 组合键不误提交。
- **真实 Git `HEAD` (V1 `1.0.0`) 回退兼容实测**：用未修改的 `git HEAD` 版本 `HostStore` 直接打开 V2 修改后的 `hosts.sqlite`，验证已授权项目可读可信、V2 撤销的项目抛出 `HOST_NOT_AUTHORIZED`、且 V1 仍可编辑保存。
- **离线发布包检验**：无 `PATH` PowerShell 下运行 [Package-Windows.ps1](../scripts/Package-Windows.ps1) 生成 `dist/codex-ssh-tunnel-2.0.1-windows.zip`（SHA-256：`d576de25000321ae70e58edb3761e2169b9f88b83c3df1a950bdce2f2da89926`）。

### B. 仍需用户在真实 Codex Desktop 中确认的项目（P4 终验手工清单）

下列项目因涉及 Electron 宿主真实侧栏交互窗口与交互式拼音输入法，需在真机 Codex Desktop（当前基线 `26.1120.6357.0`）做最终目视确认：
1. 用包内 `Install-Windows.ps1` 安装（或从已解压缩产物运行），在真实 Desktop 新聊天中从「＋」入口与模型对话卡片打开 `2.0.1` 工作台。
2. 在 **~320px 窄侧栏**、深色与浅色主题下核对「项目授权 / 主机库 / 隧道会话 / 文件切换器」视觉观感与焦点高亮。
3. 在真实侧栏路径框与搜索框开启中文拼音输入法键入候选词并按 `Enter` 上屏，确认不会误触发提交。
4. 点击「确认并保存授权」「测试连接」「新建/编辑主机」「核对指纹」，确认本机 Windows 弹窗正常置顶弹出、系统私钥文件框与 DPAPI 密码录入正常、取消不落库、保存后侧栏实时刷新。
5. （可选）用 V1 发布包重新执行 `Install-Windows.ps1` 验证真实 Desktop 内的降级与现有库直连。
