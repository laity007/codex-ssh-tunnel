# codex-ssh-tunnel

面向 Codex 桌面端的多主机 SSH 与 SFTP 工作台。用户为本地项目选择可访问的 SSH 主机，在聊天旁打开终端和双栏文件管理器。模型通过本地 MCP 工具使用同一组授权，密码、私钥和口令由本机管理。

**项目状态（2026-12-01）**　已完成前期可行性验证，当前仓库发布开发规划。首个可安装的功能版本、Codex 桌面视图和真实远程连接均待开发验收。

- [完整开发规划](docs/development-plan.md)涵盖功能范围、架构、安全边界、迭代顺序、测试和发布条件。
- [上游 dsh-ssh-tunnel v1.3.0](https://github.com/OMSociety/dsh-ssh-tunnel/tree/v1.3.0) 是功能对照基线。它提供 DSH 主机库、项目授权、交互终端和双栏 SFTP。
- [Codex MCP](https://developers.openai.com/codex/mcp/) 和 [MCP App 聊天标签入口](https://github.com/openai/mcp-extensions/blob/main/docs/spec.md#thread-entrypoint) 是拟使用的宿主接口。
