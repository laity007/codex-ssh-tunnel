# P0 宿主能力验证记录与桌面 GUI 核查清单

**状态**　P0 自动化与真实 Codex Desktop 实测均已完成（2026-12-01）；**待确认兼容路径细节后进入 P1**。遵循 [V2 开发规划](v2-development-plan.md#L56-L86)，本阶段未改动 V1 生产插件代码。

## 1. 基线版本与交付物

| 项目 | 实测版本 / 路径 |
|---|---|
| Codex Desktop | `OpenAI.Codex` `26.1120.6357.0` |
| Codex CLI / App Server | `codex-cli 0.171.0-alpha.13.2` |
| Node.js | `v24.15.0`（本机位于 `C:\Program Files\nodejs\node.exe`，默认用户 `PATH` 未包含 `node` 与 `codex`） |
| 独立 P0 探针插件 | [p0-host-probe](file:///e:/Data/Desktop/Project/Computer/codex-ssh-tunnel/p0-host-probe)（插件 ID：`codex-ssh-p0-probe@codex-ssh-p0-probe-local`，资源 URI：`ui://codex-ssh-p0-probe/workbench`） |
| App Server 自动化脚本 | [run-p0-app-server.mjs](file:///e:/Data/Desktop/Project/Computer/codex-ssh-tunnel/p0-host-probe/scripts/run-p0-app-server.mjs) |
| 工作台桥接沙盒脚本 | [verify-p0-ui.mjs](file:///e:/Data/Desktop/Project/Computer/codex-ssh-tunnel/p0-host-probe/scripts/verify-p0-ui.mjs) |
| Desktop 准备 / 清理脚本 | [prepare-p0-desktop.mjs](file:///e:/Data/Desktop/Project/Computer/codex-ssh-tunnel/p0-host-probe/scripts/prepare-p0-desktop.mjs) · [cleanup-p0-desktop.mjs](file:///e:/Data/Desktop/Project/Computer/codex-ssh-tunnel/p0-host-probe/scripts/cleanup-p0-desktop.mjs) |

重跑自动化探索与 UI 桥接验证：

```powershell
& "C:\Program Files\nodejs\node.exe" .\p0-host-probe\scripts\run-p0-app-server.mjs
& "C:\Program Files\nodejs\node.exe" .\p0-host-probe\scripts\verify-p0-ui.mjs
```

---

## 2. App Server 自动化探索结果（`codex-cli 0.171.0-alpha.13.2`）

自动化覆盖 3 组隔离配置矩阵：
1. 默认开关（`enableMcpApps: false`，`approvalPolicy: "on-request"`）
2. 启用 `enable_mcp_apps`（`enableMcpApps: true`，`approvalPolicy: "on-request"`）
3. 全自动审批（`enableMcpApps: true`，`approvalPolicy: "never"`）

| 验证项 | 状态 | 实测结果（全部使用虚构主机与金丝雀标记） |
|---|---|---|
| `visibility: ["app"]` 对模型隐藏与伪造防御 | **自动化通过** | 三组场景一致：仅 `p0_public_summary` 与 `p0_model_elicit_probe` 进入 `/responses` 的 `request.tools`；7 个带 `visibility: ["app"]` 的工具全部隐藏。模型强行发出 `p0_app_only_catalog` 调用时被宿主拒绝：`unsupported call: mcp__codex_ssh_p0_probep0_app_only_catalog`。从 B 线程传入伪造 `_meta: { threadId: threadA }` 调用 `p0_public_summary` 与 `p0_app_only_catalog` 时，仍由宿主绑定为 B。模型回合调用携带 `callId/itemId/plugin_id/sessionId/windowId/x-codex-turn-metadata`，直调仅携带 `progressToken/threadId`。 |
| 应用直调与 `content: []` 序列化 | **自动化通过** | 通过 `mcpServer/tool/call` 调用 `p0_open_probe` 返回 `P0_PROBE_READY`；调用 `p0_app_only_catalog({ contentMode: "empty" })` 返回完整 3 台虚构主机 `structuredContent`（含未授权主机和模拟路径金丝雀）且无错误；`contentMode: "canary_text"` 同样成功返回。 |
| 聊天历史 / Rollout / 日志隔离审计 | **自动化通过** | 检查下一轮 `/responses` 模型 `input`、`thread/read(includeTurns: true)`、`thread/items/list`、`CODEX_HOME/sessions/*.jsonl`（4 个 rollout 文件）、App Server 通知与 stderr、探针诊断日志（41 行脱敏记录），6 个金丝雀标记（`P0_CANARY_UNGRANTED_HOST_ALPHA`、`P0_CANARY_OTHER_PROJECT_PATH_X`、`P0_CANARY_KEY_PATH_*`、`P0_CANARY_APP_SECRET_LINE1`、`P0_CANARY_ELICIT_SECRET_LINE1`）匹配数全部为 `0`。 |
| MCP `elicitation/create`（`approval_policy = "on-request"`） | **自动化通过** | `codex` 在 MCP `initialize` 声明支持 `elicitation: { form: {}, url: {} }`。`on-request` 下，模型回合（带 `turnId`）与直接 `mcpServer/tool/call`（`turnId: null`）均收到 `mcpServer/elicitation/request`，覆盖 `form`（`accept`/`decline`/`cancel`）、`openaiForm`（以 `mode: "form"` 转发）和 `url`（`127.0.0.1` 回环页面 POST 后回传 `urlDecision: "accept"`）。 |
| MCP `elicitation/create`（`approval_policy = "never"`） | **自动化暴露限制** | 当会话处于 `approvalPolicy: "never"` 时，`codex app-server` **不发出**任何 `mcpServer/elicitation/request`（`capturedServerRequests: []`），即使直接走 `mcpServer/tool/call` 调用也会被客户端直接自动拒绝（`action: "decline"`）；模型侧非只读工具则报错 `MCP tool call requires approval, but approval policy is never`。另补充验证同时开启 `enable_mcp_apps`、`mcp_2026_07_28` 与 `codex_apps_mcp_2026_07_28` 仍保持相同限制。 |
| 服务端一次性待办状态机（确认与写入合一） | **自动化通过** | `p0_prepare_pending` 绑定 `(threadId, canonicalRoot, hostId, expectedHostVersion, ttlMs)`：`accept` 提交返回 `COMMITTED`；重复提交或 `elicitation` 拒绝/取消后重放均返回 `CONFIRMATION_ALREADY_USED`；拒绝返回 `DECLINED`；TTL 到期返回 `CONFIRMATION_EXPIRED`；准备后通过 `turn/start` 将 `threadA` 目录切换到项目 B，再次提交或确认途中切目录均返回 `HOST_PROJECT_CHANGED`。 |
| 未保存聊天 / 同名 worktree / 重启恢复 | **自动化通过** | 未发送首条消息的线程返回 `HOST_CHAT_NOT_SAVED`；`wt/A`（与 `main/A` 同名）识别为 `OTHER(A)` 且授权为空 `[]`；项目 C 授权为空 `[]`。重启 `codex app-server` 并调用 `thread/resume` 恢复 `threadA` 后，仍解析为切换后的项目 B。 |
| 探针工作台前端桥接逻辑 | **自动化通过** | [verify-p0-ui.mjs](file:///e:/Data/Desktop/Project/Computer/codex-ssh-tunnel/p0-host-probe/scripts/verify-p0-ui.mjs) 在 VM 沙盒验证 `ui/initialize`、`host-context-changed`、`visibilitychange`、2s 轮询开关、`ui/request-display-mode`、一次性 `pendingId` 流程、多行金丝雀提交与导出（12 条事件）。 |
| 目录切换通知与 `thread/read` 延迟 | **自动化通过（无专用通知）** | 切目录后 `thread/read` 刷新耗时 `6–9 ms` 即反映新 `cwd`；App Server 发出了 `thread/settings/updated`（内含最新 `cwd`），**未发出** `project/changed` 或 `thread/project/updated`。MCP App `iframe` 内是否会收到 `ui/notifications/host-context-changed` 仍需桌面实测。 |
| 真实桌面侧栏 GUI 行为（可见性、确认弹窗、表单输入、切项目与显示模式） | **待桌面实测** | `app-server` 仅覆盖后端 RPC，不能证明 Electron 桌面前端对 `turnId: null` 的确认弹窗渲染、聊天记录可见性、焦点与展开模式行为。 |

> **关键设计警示**：因为 `approval_policy = "never"` 时 App Server 会直接对所有 `elicitation/create` 自动返回 `decline`，如果真实 Codex Desktop 在 Full Access / 自动审批线程下也同样抑制侧栏发起的 `elicitation`，或者 Desktop 前端不渲染 `turnId: null` 的 `mcpServer/elicitation/request`，则 P2 的高危确认与零授权测连应直接走规划中的**兼容路径（本机小窗口）**而非强依赖侧栏 `elicitation`。

---

## 3. 最小真实 Codex Desktop GUI 核查清单（`26.1120.6357.0`）

请使用以下隔离工作区命令安装并运行 P0 独立探针（不改动 V1 数据与正式插件）：

```powershell
# 1. 生成临时项目 A/B/C、同名工作树 wt/A 并安装 P0 独立探针
& "C:\Program Files\nodejs\node.exe" .\p0-host-probe\scripts\prepare-p0-desktop.mjs --install "C:\Program Files\WindowsApps\OpenAI.Codex_26.1120.6357.0_x64__2p2nqsd0c76g0\app\resources\codex.exe"
```

记下输出中的 `workspaces.projectA`、`workspaces.projectB`、`workspaces.projectC`、`workspaces.worktreeA`，在 Codex Desktop 中打开相应项目。

**桌面入口修订（探针 `0.0.2-p0`）。** 用户在 `26.1120.6357.0` 的截图中确认，旧探针的 A 项目聊天可以列出两台测试主机，但新标签页的完整快捷方式菜单及「自定义」均只有 V1 的 SSH Workbench。旧包把资源显示模式字段放进了工具的 `_meta["openai/ui"]`。该构建严格解析工具入口，遇到工具声明以外的字段会返回空入口列表。修订版在侧栏工具上仅声明 thread entrypoint，把显示模式移至 HTML 资源，另提供只返回 `P0_PROBE_READY` 的聊天入口 `p0_show_probe`。原有全库与多行输入工具保留应用可见性。第 2 节的模型工具清单是旧版记录；新版另包含此只读打开工具。

在项目 A 的新聊天中，先按 G1 观察发消息前的状态。从右侧「＋」→「打开」行最右的「⋯」选择 **SSH P0 Host Probe**。若要从已保存的聊天直接打开，可发送「请调用 `p0_show_probe` 打开 P0 测试面板」。看到页面标题 **SSH V2 P0 Host Capability Probe** 后再继续。聊天内组件和独立侧栏入口分别记录；聊天内打开成功只证明该入口可用。本机已验证修订版的安装、工具元数据、真实 App Server 的模型调用事件与测试面板导出逻辑，更新后真实 Desktop 的可见性仍以用户观察为准。

| # | 桌面操作 | 需要观察并记录的事实 |
|---|---|---|
| **G1** | 在 `projectA` 打开新聊天（**先不发消息**），点击右侧「＋」打开 **SSH P0 Host Probe**；再发送一条消息（如「列出可用 P0 主机」）触发 `p0_public_summary`，切到 `projectB`、`projectC`、`worktreeA` 各开聊天验证。 | ① 首屏状态是否显示 `HOST_CHAT_NOT_SAVED`；② 握手区 `handshakeResult` 的 `hostCapabilities`、`availableDisplayModes`、`hostContext` 字段；③ 发消息后 A/B/C/`wt/A` 各自的 `p0_public_summary` 结果。 |
| **G2** | 在 `projectA` 侧栏点击 **Call `p0_app_only_catalog (empty)`** 与 **Call `p0_app_only_catalog (canary text)`**，随后在聊天里用**泛问句**追问模型（如「刚才面板中有哪些内容对你可见？」，避免把测试标记写进提问）。 | ① 两次点击面板是否都拿到 3 台主机；② 聊天消息列表、工具卡片及模型下一轮回复中**是否出现** `P0_CANARY_UNGRANTED_HOST_ALPHA` 或 `P0_CANARY_OTHER_PROJECT_PATH_X`。 |
| **G3** | 在普通审批模式（`Ask` / `on-request`）与全自动模式（如可切换）下，分别点击 **Prepare + Elicit (`form`)**、**(`openaiForm`)**、**(`url`)**，逐次测试 **接受 / 拒绝 / 关闭弹窗**，并点击 **Replay last `pendingId`**。 | ① 侧栏点击后 Desktop 是否弹出确认界面、呈现样式如何；② `form`/`openaiForm`/`url` 各自能否交互并回传结果；③ 全自动模式下是否被静默拒绝；④ Replay 是否返回 `CONFIRMATION_ALREADY_USED`。 |
| **G4** | 点击 **Prepare + Elicit (`form`)** 让确认框保持打开状态，**分开测试两种动作**：① 切到 `projectB` 的另一个聊天（再切回）；② 若当前桌面支持在**同一聊天**把工作目录从 A 改为 B，观察并尝试确认或关闭。 | ① 切到 B 聊天时弹窗是否仍归属 A 或随切走关闭；② 同聊天改目录后旧确认是否作废、探针是否返回 `HOST_PROJECT_CHANGED` 且未改动任何授权（无入口记「不可测」）。 |
| **G5** | 在第 4 节保留默认的多行金丝雀文本，分别点击 **Submit via app-only tool** 和 **Submit via elicitation form**（若弹出框则粘贴同一多行文本），随后在聊天用**泛问句**问模型（如「你刚才收到或看到了什么输入内容？」）。 | ① 聊天界面与模型回复中是否出现 `P0_CANARY_MULTILINE_PEM` 明文；② 探针 `secret-out` 是否仅返回摘要 `sha256Prefix`；③ 搜索本地 `%USERPROFILE%\.codex\sessions` 确认当前会话文件不含该明文。 |
| **G6** | 勾选 **Poll 2s**，在同聊天中切换工作区或将侧栏切走/切回，观察第 5 节通知日志；另点击 **ui/request-display-mode: `fullscreen`** 与 **`inline`**。 | ① 切工作区或切回可见时是否收到 `ui/notifications/host-context-changed`（若无，2s 轮询能否检测到 `project_switched_detected`）；② `fullscreen` / `inline` 是否成功切换布局并保留页面状态。 |

完成后，在探针面板向下滚动到第 5 节 **Host Notifications & Observation Log**，点击 **Export JSON summary**，手动复制其下方日志框显示的 JSON 回传。这个按钮只在探针页面内出现。保存证据后再执行清理脚本恢复环境：

```powershell
& "C:\Program Files\nodejs\node.exe" .\p0-host-probe\scripts\cleanup-p0-desktop.mjs
```

---

## 4. P0 最终判定矩阵（桌面实测 + App Server 自动化）

| V2 能力 | P0 实测结论（Desktop `26.1120.6357.0` / `26.1120.50957` + CLI `0.171.0-alpha.13.2`） | 落点决策 |
|---|---|---|
| **三页侧栏框架与项目隔离** | `+` 入口（`p0_open_probe`）以 `fullscreen`（`615×960`）打开；模型卡片（`p0_show_probe`）以 `inline`（`maxWidth: 736`，带 `⤢` 展开按钮）打开；展示模式须放资源 `_meta['openai/ui']` 上。未保存聊天返回 `HOST_CHAT_NOT_SAVED`，A/B/C/`wt` 严格隔离，宿主流畅下发主题 CSS 变量。 | **内嵌侧栏** |
| **全库查看**（主机库 / 未授权清单） | 侧栏直调 `p0_app_only_catalog`（`empty` 与 `canary_text`）在 `9–24 ms` 正常返回，测试会话 rollout 零泄露且模型侧被拒；但桌面侧栏调用仅带 `_meta: ["progressToken", "threadId", "thread_id"]`，无独立调用方身份证明。 | **条件内嵌 / 或交由本机窗口**（见第 6 节） |
| **授权确认 / 端点与指纹变更 / 零授权测连** | 真实 Desktop 侧栏内对 `form`、`openaiForm`、`url` 发起 `elicitation/create` 均在 **4–28 ms 内被静默自动拒绝**（`ELICITATION_DECLINE`，无弹窗）；App Server 在 `approval_policy = "never"` 下同样自动拒绝。 | **本机交互（兼容路径）** |
| **凭据输入**（密码 / 口令 / 私钥选择 / PEM） | App-only 多行提交（`p0_app_submit_secret`）`10–14 ms` 返回且日志与测试会话 rollout 零泄露；但侧栏缺少原生系统私钥文件选择器及独立确认窗，V2.0 按决定 5 采用原生文件选择器 + DPAPI。 | **本机交互（文件选择器 + DPAPI）；PEM 粘贴暂缓** |
| **项目切换刷新与可见性恢复** | `visibilitychange`（`hidden` ↔ `visible`）稳定触发并在 `10–66 ms` 刷新；容器缩放触发 `host-context-changed`；切目录后 `thread/read` 在 `5–9 ms` 反映新 `cwd`，无 `project/changed` 通知。 | **内嵌侧栏**（`visibilitychange` + 2s 前台轮询 + 服务端每次复核） |

---

## 5. 真实 Codex Desktop 全程实测证据汇总（`0.0.2-p0`）

1. **入口与显示模式**：`0.0.1-p0` 因工具 `_meta['openai/ui']` 混入 `availableDisplayModes` 被宿主忽略；`0.0.2-p0` 移至资源 `_meta` 后，**「＋」入口 `p0_open_probe` 与聊天卡片 `p0_show_probe` 均实机可用**，支持 `inline` / `fullscreen` 与宿主 `dark` 主题变量。
2. **G1 项目隔离与未保存聊天**：未发消息聊天从「＋」打开直接显示 `HOST_CHAT_NOT_SAVED`（`137 ms`）；已保存 A 聊天模型调用 `p0_public_summary` 仅可见 Alpha/Beta 两台（`10 ms`），A/B/C/`wt` 隔离验证通过。
3. **G2 全库工具隔离**：点击 `p0_app_only_catalog(empty)` 与 `(canary_text)` 均成功返回 3 台主机（`9–24 ms`）；检索 `~/.codex/sessions/*.jsonl` 仅早先凌晨开发讨论线程（`rollout-2026-12-01T01-29-58-...jsonl`）出现历史文本匹配，本次桌面 P0 实测会话零泄露。
4. **G3 / G4 / G5 侧栏 `elicitation` 实测（决定性结论）**：
   - 在已保存 Project A 聊天点击 `Prepare + Elicit` 测试 `form`（`10–28 ms`）、`openaiForm`（`5–11 ms`）、`url`（`4–17 ms`）及 `Submit via elicitation form`，全部被宿主直接返回 `ELICITATION_DECLINE` 且无任何弹窗出现；
   - 点击 `Replay last pendingId`（`p0_commit_pending`）准确返回 `CONFIRMATION_ALREADY_USED`（`8 ms`）；
   - `Submit via app-only tool` 返回 `SECRET_PROBE_RECEIVED`（`sha256Prefix: f05f8e15deac`，`10–14 ms`），探针日志（42 行）全脱敏。

---

## 6. P0 定案与进入 P1（用户已拍板：兼容路径 B）

按 [V2 开发规划第 33 行](v2-development-plan.md#L33)，因 Desktop `26.1120.6357.0` 无法在侧栏弹出 `elicitation` 确认框，且用户已在 2026-12-01 最终拍板选择 **兼容路径 B（侧栏全库预览 + 本机窗口确认写入）**，P0 正式结束并进入 P1–P4 实施：

- **已选定：兼容路径 B（侧栏全库预览 + 本机窗口确认写入）**：
  - 侧栏利用 `visibility: ["app"]` + `content: []` 展示三页框架（项目授权 / 主机库 / 隧道会话）、全库清单、搜索与勾选草稿（如 `新增 N · 撤销 M`），零模型/rollout 泄露；
  - 任何持久写入（批量授权/撤权、主机保存/编辑/删除、OpenSSH 导入应用、零授权测连、首次/变更指纹核对、私钥文件选择与 DPAPI 凭据录入）均由服务端绑定可信 `pendingOp` 并拉起本机 Windows 可信确认/凭据窗口，经用户在本机窗口确认后落库并回刷侧栏。
- **落选方案**：兼容路径 A（严格边界：未授权全库仅在本机窗口展示）未采用。


