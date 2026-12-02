# Windows release verification

The Windows release is **1.0.0**. Download `codex-ssh-tunnel-1.0.0-windows.zip` and its `.sha256` file from the [GitHub release](https://github.com/laity007/codex-ssh-tunnel/releases/tag/v1.0.0). See the [Windows user guide](windows-user-guide.md) for installation, host setup, recovery, upgrade and uninstall. The Windows ZIP contains its dependency inventory, license files, upstream attribution and three local setup scripts.

## Build and verify

```powershell
npm ci --ignore-scripts
powershell.exe -NoProfile -File .\scripts\Package-Windows.ps1
```

Run `npm test` to verify from source. To verify a specific archive, extract it, set the task-scoped `CODEX_SSH_TUNNEL_TEST_MARKETPLACE` environment variable to its expanded directory, and run `npm test`. On Windows, set `CODEX_SSH_TUNNEL_TEST_PREVIOUS_MARKETPLACE` to an extracted previous release to test that exact version during upgrade and rollback. Otherwise, the suite generates an older-version fixture. The integration test starts an isolated Codex App Server with a temporary Codex home and separate local account data paths.

Verify the downloaded ZIP against the digest in its `.sha256` asset.

```powershell
Get-FileHash -Algorithm SHA256 -LiteralPath .\codex-ssh-tunnel-1.0.0-windows.zip
```

## Release checks

| Scope | Evidence |
|---|---|
| Windows 10 19045, Node.js 22.13.0 and 24.22.3, Codex CLI 0.171.0-alpha.13.2 | Each Node version passed the 20 applicable tests, with one Linux-only test skipped. The actual installer and uninstaller run in the isolated user configuration. The suite verifies SSH, SFTP, authorization, project switching, shared PTY, host and service restarts and preserved authorization data after uninstall. [Stress and interruption results](m4-compatibility.md#稳定性验收) record simultaneous transfers in two chats and recovery from forced service termination. |
| Windows package upgrade and rollback | The `rc.9` and `1.0.0` archives were installed in the same isolated Codex profile. Upgrade stopped the running broker and loaded the `1.0.0` workbench. Rollback loaded the `rc.9` workbench. Both versions reconnected to the saved host using its existing grant and trusted fingerprint. Restoring a stopped-service database backup recovered the removed grant and preserved the DPAPI-protected broker key. |
| Windows Server 2022 CI | 20 tests passed, with one Linux-only test skipped. The hosted runner previously reproduced a Windows PowerShell `Add-Type` stall in a Codex MCP process. Direct loading of the same .NET Framework system assembly restored the DPAPI operation and the entire isolated package test. [Passing run](https://github.com/laity007/codex-ssh-tunnel/actions/runs/46780226872) |
| Archive contents | Marketplace, plugin and MCP manifests verified. Seven locked runtime dependencies and their license files retained. Optional CPU detection and vendored test fixtures excluded. Archive checks reject database, credential and private-key file names. The dependency audit reported zero known findings at build time. |
| Real Codex Desktop 26.1120.6357.0 | M0 verified the sidebar and project isolation. rc.4 established an SSH session in a saved Desktop chat after the fixture restarted. The operator confirmed that the chat model read the same terminal marker and the native upload appeared in the remote pane. Native Windows IME composed `输入法验收`, which the broker received with the Enter byte. The fixture now echoes CRLF for Enter, and the protocol regression checks the raw PTY input and the resulting echo. A separate test file uploaded through the same project broker and downloaded in the native Files pane matched the original SHA-256. |
| Server compatibility | Authenticated SSH and SFTP loopback exercised using ssh2. The independent OpenSSH job passed 16 tests against a loopback OpenSSH server with temporary keys, with five Windows-only tests skipped. [Passing run](https://github.com/laity007/codex-ssh-tunnel/actions/runs/46780226872) |

Windows DPAPI protects passwords, passphrases and the local service pairing key. A consistent backup and restore uses the same Windows account and device. Revocation applies to future operations and outstanding sessions. Remote commands and bytes that have already reached the server retain their effects.
