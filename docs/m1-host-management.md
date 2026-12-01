# M1 主机和信任管理

M1 引入本机 Windows 管理器及 Codex 的 `list_hosts`。管理器管理主机、项目访问和 SSH 主机指纹。Codex 从当前聊天查询项目根，仅返回该根获准的主机摘要。

## 本地预览

此前安装过 M0 探针时，重新安装同一 marketplace 中的插件以使用 0.2.0。

```powershell
npm ci --ignore-scripts
codex plugin marketplace add (Get-Location).Path
codex plugin add codex-ssh-tunnel@codex-ssh-tunnel-local
powershell.exe -NoProfile -STA -File .\plugins\codex-ssh-tunnel\manager\manager.ps1 -NodeExecutable (Get-Command node.exe).Source -CodexExecutable (Get-Command codex.exe).Source
```

在管理器中填写主机端点和 SSH 用户。选择私钥文件或密码认证。用 **Choose** 选择 Codex 项目目录，再点击 **Grant access**。第一次点击 **Test SSH connection** 会列出新指纹。通过独立可信来源核对指纹后，选中该项并点击 **Review and trust**，然后重试连接。

切换到 Codex Desktop，在该项目新开聊天并请求列出本项目获准的 SSH 主机。另一个工作区使用独立授权。撤权时选中管理器中的已保存项目授权，点击 **Revoke selected grant**。该项目下一次请求将看不到这台主机。

## 数据和行为

- 主机目录、项目授权、指纹和端点版本保存在当前 Windows 用户的本地应用数据目录。私钥以本机文件引用保存，管理器输入的密码和口令用 Windows DPAPI `CurrentUser` 保护。管理器通过本机子进程的标准输入提交管理请求。
- Codex `list_hosts` 从宿主上下文读取项目根，通过只读数据库连接返回主机 ID、名称、地址、端口、SSH 用户、认证类型及信任状态。换目录、缺少聊天上下文或宿主查询失败时不使用工具参数中的项目路径。
- 修改主机地址、端口或用户会使旧连接许可和指纹失效。拒绝新指纹会保留旧指纹。更改或撤销授权后，早先取得的许可失效。窗口重开后，已保存的授权和已确认指纹继续生效。
- M1 的连接测试验证 SSH 握手和认证后关闭连接。持续交互终端、实时关闭远端操作和连接共享由 M2 的会话服务负责。

## 验收记录

`npm test` 覆盖首次拒绝、确认后连接、远端密钥变化、端点修改、撤权后的旧许可失效、重启后重读授权、保护凭据损坏和探针输出脱敏。SSH 使用独立的本机回环夹具，远端可观察认证尝试次数。Windows 集成还运行了管理器原生控件的保存、授权、测试、拒绝与撤权事件。指纹确认对话框中的人工决定由管理器提交，底层协议验收核对了接收结果和 SSH 行为。
