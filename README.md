# codex-ssh-tunnel

面向 Codex 桌面端的多主机 SSH 与 SFTP 工作台。用户为本地项目选择可访问的 SSH 主机，在聊天旁打开终端和双栏文件管理器。模型通过本地 MCP 工具使用同一组授权，密码、私钥和口令由本机管理。

**项目状态（2026-12-01）**　M0 宿主验证通过，M1 主机与信任管理进入开发。仓库包含可安装的只读探针、虚构项目与回环 SSH 测试夹具。当前插件版本提供宿主验证，业务主机的管理与 SSH/SFTP 能力按里程碑交付。

- [完整开发规划](docs/development-plan.md)涵盖功能范围、架构、安全边界、迭代顺序、测试和发布条件。
- [M0 宿主验证](docs/m0-host-verification.md)记录可重跑测试、桌面验收步骤和项目绑定设计。
- [上游 dsh-ssh-tunnel v1.3.0](https://github.com/OMSociety/dsh-ssh-tunnel/tree/v1.3.0) 是功能对照基线。它提供 DSH 主机库、项目授权、交互终端和双栏 SFTP。
- [Codex MCP](https://developers.openai.com/codex/mcp/) 和 [MCP App 聊天标签入口](https://github.com/openai/mcp-extensions/blob/main/docs/spec.md#thread-entrypoint) 是拟使用的宿主接口。
