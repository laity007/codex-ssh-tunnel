# M0 宿主验证

开发规划的第一道验收关是证明模型工具与聊天标签能使用同一个可信项目身份。此处使用虚构主机、虚构会话和临时项目。SSH 服务只监听回环地址，接受一个固定的测试命令。

## 测试状态

自动化使用 Windows 10（19045）、Node.js 24.22.3、Codex CLI 0.171.0-alpha.13.2。实机使用同一台 Windows 主机上的 Codex Desktop 26.1120.6357.0。

| 检查 | 证据 |
|---|---|
| 本地插件安装与进程启动 | Codex CLI 0.171.0-alpha.13.2 用独立配置安装并启动 Windows 探针。原生 `.mcp.json` 通过 `cwd: "."` 从安装目录执行探针。 |
| 聊天到项目的对应 | `thread/read` 仅请求元数据。独立 App Server 可读取真实已保存桌面聊天的 `cwd`，也能从隔离 App Server 查找已保存的 A/B 测试聊天。将 A 聊天的工作目录切到 B 后，它失去对 A 会话的访问。 |
| 显式工具调用 | A 返回一台虚构主机与本项目会话标记。B 的主机列表为空，借用 A 的会话 ID 无效，工具参数中的路径被拒绝。通过 B 的 RPC 发送 A 的 `_meta.threadId` 时也未获得授权。 |
| 模型调用链路 | 回环 Responses 夹具为 A/B 生成正常的模型工具调用。实机也验证了自然语言路径。A/B 的桌面聊天均实际执行 `open_ssh_workbench_probe` 和 `list_demo_hosts`，原始工具结果分别为 A 的 `AUTHORIZED`、一台虚构主机和 B 的 `PROJECT_NOT_AUTHORIZED`、零台。 |
| MCP App 资源 | App Server 读到 `text/html;profile=mcp-app` 工作台资源。Windows Desktop 已看到聊天内组件、来源菜单和新标签页打开入口。操作者确认 A/B 两个聊天均能打开侧栏入口并点击按钮。截图中的面板按钮结果与自然语言线路一致，A 授权并显示一台，B 拒绝并显示零台。 |
| 回环 SSH | `ssh2` 夹具接受合成密码并返回固定标记与退出码 0。它与只读 MCP 探针独立运行。 |

## 项目绑定和管理入口

候选方案以本机 stdio 连接上收到的聊天 ID 发起 Codex App Server 的 `thread/read` 元数据查询，取服务返回的工作目录并规范化成现存目录。用户通过本机管理面把主机授权给该目录。探针用人工初始化的 A/B 配置模拟这张授权表。工具请求体中的项目路径、调用方身份或会话 ID 不参与决定当前项目。缺少聊天 ID、聊天尚未保存、目录丢失和查询失败均返回关闭状态。[App Server 的保留 MCP 元数据](https://github.com/openai/codex/blob/main/codex-rs/app-server/README.md#mcp-app-ui)

该绑定覆盖已保存、本地可查询的聊天。真实 Desktop 在 A/B 各自所选目录上通过验收，单聊天目录覆盖由 App Server 集成验证。工作树按实际目录独立授权。生产版须从用户配置区加载授权数据及可信宿主路径，自动化夹具的环境变量覆盖仅用于测试。

人工管理入口优先采用本机独立管理视图。主机编辑、授权、指纹确认与秘密输入走本机专用管理通道。聊天视图可显示授权和连接状态。独立管理面的选择避免依赖 MCP App 工具可见性或表单字段来判断操作者。应用级隔离覆盖通过插件进入的调用，同一 Windows 用户下的其他程序及其系统权限由操作系统管理。

A/B 实机检查完成后，同一个桌面 App Server 仍同时持有两个探针进程。后续共享会话、授权更新和撤权由单个本机服务持有，MCP 子进程转发经校验的请求。进程实例观察尚不能说明同一聊天的面板与模型是否共用一条连接。

M0 在当前 Windows 构建通过。已选定独立的本机人工管理面与宿主查询绑定。SSH 夹具通过单独的握手和固定命令协议验证，正式凭据、指纹授权和桌面 SSH 连接进入后续阶段。

## 重跑自动化测试

从仓库根目录运行，需 Node.js 22+ 和可执行的 Codex CLI。CLI 路径不在 PATH 时，可通过环境变量 `CODEX_SSH_TUNNEL_PROBE_CODEX` 传入其绝对路径。

```powershell
npm ci --ignore-scripts
npm test
```

集成测试创建临时 Codex 配置、A/B 工作区和回环模型端点。真实帐户、真实 SSH 主机与日常 Codex 配置均不参与测试。

## Windows Desktop 实机验收

从当前桌面对应的 Windows 用户配置运行以下命令。初始化脚本会打印两个临时项目路径，配置已经存在时会退出并保留原文件。

```powershell
node scripts/prepare-desktop-probe.mjs --default (Get-Command codex.exe).Source
codex plugin marketplace add (Get-Location).Path
codex plugin add codex-ssh-tunnel@codex-ssh-tunnel-local
```

1. 在 Desktop 中分别选择脚本打印的 A/B 文件夹，开新聊天。各发送「用 Codex SSH Tunnel 探针查看当前项目可见的测试主机」。保存工具卡片中的结果。A 应返回 `AUTHORIZED` 和一台虚构主机。B 应返回 `PROJECT_NOT_AUTHORIZED` 和零台。
2. 在已保存的 A/B 聊天标签入口分别打开 **SSH Workbench Probe**。记录入口是否出现和打开后的状态，然后点击 **Check project access**。比较入口返回与按钮返回的项目和状态。
3. 可在测试聊天中用同一个会话标识 `m0-demo-session` 请求读取标记。A 应得到 `M0_PROJECT_A_SESSION`，B 无权读取。
4. 记录 Desktop、CLI、Node.js、Windows 版本，聊天目录和观察到的工具结果。CLI 资源读取通过仍需核实 Desktop 的渲染。记录在新聊天、已完成首轮的聊天或宿主重开后是否出现差异。

插件卸载命令为 `codex plugin remove codex-ssh-tunnel@codex-ssh-tunnel-local`。用 `codex plugin marketplace remove codex-ssh-tunnel-local` 移除源。两个命令只处理安装项，用户可另行删除本地 `~/.codex-ssh-tunnel/m0-fixtures.json` 和脚本创建的临时项目。
