# M2 共享 SSH 终端

0.3.1 开发版提供 8 项主机、连接、命令和终端工具。Codex 的聊天标签通过 `SSH Workbench` 打开 xterm。同项目的模型与面板可以复用一条 SSH 会话及其远端 PTY。每个项目通过宿主聊天身份独立授权。

## 从本地构建安装

在 Node.js 22.13+ 与 Windows 的 Codex CLI 环境中，从仓库根目录运行。

```powershell
npm ci --ignore-scripts
$codexSshMarketplace = node scripts/stage-plugin.mjs
codex plugin marketplace add $codexSshMarketplace
codex plugin add codex-ssh-tunnel@codex-ssh-tunnel-local
```

如果同名 marketplace 已注册于旧路径，先运行 `codex plugin marketplace remove codex-ssh-tunnel-local`，再添加新的分发目录。已注册的新目录应保留到确认升级或卸载完成。分发目录内带走锁定版本的 ssh2、xterm 和 FitAddon。

通过 [M1 Windows 管理器](m1-host-management.md)授权主机，也可以运行以下本地夹具重复 M2 验收。命令仅添加一台回环测试主机，正常退出时撤销测试授权并删除它。

```powershell
node scripts/run-desktop-terminal-fixture.mjs "<project-directory>" (Get-Command codex.exe).Source
```

在新项目聊天的侧栏标签打开 **SSH Workbench**。选择主机并连接，在 xterm 输入一个独立标记。让模型读取同一共享终端并核对标记。模型可用 `exec` 独立执行测试夹具命令 `fixture-fail`，退出码应为 23，且分别给出 stdout 和 stderr。0.3.1 的普通安装仅注册这个入口。M0 的只读探针入口由兼容性测试单独启用。

## 会话行为

- `create_session` 支持复用、新建和仅用已有会话。PTY 在首次读取、输入或调整尺寸时开启。不同聊天在同一获准项目使用同一个 ID 时共享终端。
- `exec` 在独立通道运行。它报告已知退出码、信号、超时、取消和输出截断。只有已知退出码为 0 且没有终止信号时计为成功。
- `read_session` 使用 UTF-8 字节游标。截掉旧输出时报告新起点。SSH 传输掉线时尝试有限次数重连。随后若恢复连接，客户端收到新的终端代次并提示新 shell。
- 本机服务通过 Windows 命名管道共享会话。配对密钥由当前用户的 Windows DPAPI 保护，连接双方验证挑战。主机授权在操作前及结果交付前校验。服务定期复查授权并回收已撤销会话。对于已经执行的远端指令，撤权会阻止旧结果交付。
- 本机服务复用一个 Codex 元数据读取进程，每次操作仍查询当前聊天的工作目录。集成测试验证了拥有会话的聊天切到另一个项目时，无法继续读取先前会话。在同一台 Windows 主机上，对一个已保存聊天连续读取五次，复用进程共 246 ms，逐次启动共 1233 ms。

## 验收边界

安装包与隔离 Codex App Server 集成已通过。A 可建立会话、向真实回环 PTY 写入和读回标记，B 无法借用 A 的会话 ID。协议测试覆盖中文分段、空格、回车、Ctrl+C、resize、非零退出、信号、超时、掉线重连和撤权。Chrome 中通过沙盒 iframe 模拟宿主，已观察到 xterm 初始化、连接、键盘输入经桥接发送及回显。真实 Windows Desktop 已建立 SSH 会话，用户确认聊天模型读到同一标记。本机服务收到 Windows 中文输入法实际键入的 `输入法验收` 和回车。原回环服务原样回显 CR，导致光标回到行首。修订后的测试服务回显 CRLF，回归同时验证收到的输入字节和终端显示的回显。
