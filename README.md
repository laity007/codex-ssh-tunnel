# codex-ssh-tunnel

面向 Codex 桌面端的多主机 SSH 与 SFTP 工作台。用户为本地项目选择可访问的 SSH 主机，在聊天旁打开终端和双栏文件管理器。模型通过本地 MCP 工具使用同一组授权，密码、私钥和口令由本机管理。

**项目状态（2026-12-01）**　Windows 候选版 `1.0.0-rc.6` 已打包。24.22.3 Node.js 和隔离的 Codex 配置通过全部 Windows 适用测试，独立 Linux/OpenSSH 验证已通过。真实 Codex Desktop 已验证项目授权、工作台入口和建立 SSH 会话。原生中文输入法、模型读取共享标记、原生文件往返及干净桌面配置仍分别记录在发行验收中。

- [完整开发规划](docs/development-plan.md)涵盖功能范围、架构、安全边界、迭代顺序、测试和发布条件。
- [M0 宿主验证](docs/m0-host-verification.md)记录可重跑测试、桌面验收步骤和项目绑定设计。
- [M1 主机和信任管理](docs/m1-host-management.md)说明本地预览、人工授权、指纹验证和测试范围。
- [M2 共享 SSH 终端](docs/m2-shared-terminal.md)说明如何构建安装包并复验人机共用会话。
- [M3 双栏 SFTP](docs/m3-sftp-workbench.md)记录九项文件操作、路径防护和传输验收。
- [M4 功能与兼容性](docs/m4-compatibility.md)记录 OpenSSH 导入、中英界面、并发和重启。
- [Windows 使用指南](docs/windows-user-guide.md)和[候选版验收表](docs/release-candidate.md)提供安装、升级、卸载与已测范围。
- [上游 dsh-ssh-tunnel v1.3.0](https://github.com/OMSociety/dsh-ssh-tunnel/tree/v1.3.0) 是功能对照基线。它提供 DSH 主机库、项目授权、交互终端和双栏 SFTP。
- [Codex MCP](https://developers.openai.com/codex/mcp/) 和 [MCP App 聊天标签入口](https://github.com/openai/mcp-extensions/blob/main/docs/spec.md#thread-entrypoint) 是拟使用的宿主接口。
