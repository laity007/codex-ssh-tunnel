# Windows release candidate

The local candidate is **1.0.0-rc.9**. See the [Windows user guide](windows-user-guide.md) for installation, host setup, recovery, upgrade and uninstall. The Windows ZIP contains its dependency inventory, license files, upstream attribution and three local setup scripts.

## Build and verify

```powershell
npm ci --ignore-scripts
powershell.exe -NoProfile -File .\scripts\Package-Windows.ps1
```

Run `npm test` to verify from source. To verify a specific archive, extract it, set the task-scoped `CODEX_SSH_TUNNEL_TEST_MARKETPLACE` environment variable to its expanded directory, and run `npm test`. On Windows, set `CODEX_SSH_TUNNEL_TEST_PREVIOUS_MARKETPLACE` to an extracted previous release to test that exact version during upgrade and rollback. Otherwise, the suite generates an older-version fixture. The integration test starts an isolated Codex App Server with a temporary Codex home and separate local account data paths.

The archived Windows candidate has SHA-256:

```text
f8a1e0af4e4eec145ff81a823bc088957400e66aca4d695e1ca94eb8bc9bca41
```

## Release checks

| Scope | Evidence |
|---|---|
| Windows 10 19045, Node.js 22.13.0 and 24.22.3, Codex CLI 0.171.0-alpha.13.2 | Each Node version passed the 20 applicable tests, with one Linux-only test skipped. The actual installer and uninstaller run in the isolated user configuration. The suite verifies SSH, SFTP, authorization, project switching, shared PTY, host and service restarts and preserved authorization data after uninstall. [Stress and interruption results](m4-compatibility.md#稳定性验收) record simultaneous transfers in two chats and recovery from forced service termination. |
| Windows package upgrade and rollback | The real `rc.8` and `rc.9` archives were installed in the same isolated Codex profile. Upgrade stopped the running broker, and Codex loaded the `rc.9` workbench. Rollback loaded the `rc.8` workbench. Both versions reconnected to the saved host using its existing grant and trusted fingerprint. Restoring a stopped-service database backup recovered the removed grant and preserved the DPAPI-protected broker key. |
| Windows Server 2022 CI | 20 tests passed, with one Linux-only test skipped. The hosted runner previously reproduced a Windows PowerShell `Add-Type` stall in a Codex MCP process. Direct loading of the same .NET Framework system assembly restored the DPAPI operation and the entire isolated package test. [Passing run](https://github.com/laity007/codex-ssh-tunnel/actions/runs/46780226872) |
| Archive contents | Marketplace, plugin and MCP manifests verified. Seven locked runtime dependencies and their license files retained. Optional CPU detection and vendored test fixtures excluded. Archive checks reject database, credential and private-key file names. The dependency audit reported zero known findings at build time. |
| Real Codex Desktop 26.1120.6357.0 | M0 verified the sidebar and project isolation. rc.4 established an SSH session in a saved Desktop chat after the fixture was restarted. The operator confirmed that the chat model read the same terminal marker and the native upload appeared in the remote pane. Native Windows IME composed `输入法验收`, which the broker received with the Enter byte. The fixture echoed a bare carriage return. The fixture now uses CRLF for Enter, and the protocol regression checks both raw PTY input and the resulting echo. A separate test file uploaded through the same project broker and downloaded in the native Files pane matched the original SHA-256. Full clean-profile Desktop installation and removal remain an independent check. |
| Server compatibility | Authenticated SSH and SFTP loopback exercised using ssh2. The independent OpenSSH job passed 16 tests against a loopback OpenSSH server with temporary keys, with five Windows-only tests skipped. [Passing run](https://github.com/laity007/codex-ssh-tunnel/actions/runs/46780226872) |
| Public release | Candidate is available locally. The stable version and public release are held until applicable acceptance evidence is complete. |

Windows DPAPI protects passwords, passphrases and the local service pairing key. A consistent backup and restore uses the same Windows account and device. Revocation applies to future operations and outstanding sessions. Remote commands and bytes that have already reached the server retain their effects.

## Clean Windows Desktop acceptance

Status is pending. Use a fresh Windows user profile or Windows VM, two disposable local projects, and a test SSH host with a known fingerprint. Record the package SHA-256 and the Desktop, CLI, Node.js and Windows versions.

To prepare both projects, a binary sample and a local SSH/SFTP host, run the following from a checkout of this repository in the test user's PowerShell window. Keep that window open and use the printed project paths and host details. The fixture listens on `127.0.0.1` and leaves plugin registration, host trust and grants for you to exercise through the installer and manager.

```powershell
npm.cmd ci --ignore-scripts
node .\test\fixtures\run-desktop-acceptance.mjs
```

1. Run the packaged installer, start Codex Desktop, and save a chat in each project. Open **SSH Workbench** from the side-panel new-tab menu.
2. In the Windows manager, save the test host and grant it to project A. Run the manager's connection test. Compare the reported fingerprint with the fixture's printed fingerprint, confirm it in the manager and test again. Check that A lists the host and B has no hosts. Exercise both the sidebar and a natural-language chat request.
3. In project A, connect from the workbench. Type a unique marker and check that the model reads it from the same shared session. Upload and download a binary file with Unicode and spaces in its name, then compare SHA-256 hashes.
4. Revoke the project's grant while the session is open. Check that it closes and a fresh connection is denied. Quit Desktop and the manager, run the packaged uninstaller, and reopen Desktop. Verify that a new chat no longer offers the workbench and that the manager's saved data remains on disk as documented.

For the fixture, upload the printed `filename` to `/`, download it into the printed `downloadFolder`, and compare both files with the printed `sha256` using `Get-FileHash -Algorithm SHA256`. After uninstall, press Enter in the fixture window to stop the SSH server and remove its generated client key. The test projects remain available for evidence.
