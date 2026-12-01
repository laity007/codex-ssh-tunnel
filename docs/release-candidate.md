# Windows release candidate

The local candidate is **1.0.0-rc.6**. See the [Windows user guide](windows-user-guide.md) for installation, host setup, recovery, upgrade and uninstall. The Windows ZIP contains its dependency inventory, license files, upstream attribution and three local setup scripts.

## Build and verify

```powershell
npm ci --ignore-scripts
powershell.exe -NoProfile -File .\scripts\Package-Windows.ps1
```

Run `npm test` to verify from source. To verify a specific archive, extract it, set the task-scoped `CODEX_SSH_TUNNEL_TEST_MARKETPLACE` environment variable to its expanded directory, and run `npm test`. The integration test uses that directory as its marketplace. It starts an isolated Codex App Server with a temporary Codex home and separate local account data paths.

The archived Windows candidate has SHA-256:

```text
10753089f759b3ffaa90494a012808c11f132e51c8e7117c9f9fe244e5b56e88
```

## Release checks

| Scope | Evidence |
|---|---|
| Windows 10 19045, Node.js 24.22.3, Codex CLI 0.171.0-alpha.13.2 | 20 tests pass using the expanded candidate. The actual installer and uninstaller run in the isolated user configuration. The test verifies SSH, SFTP, authorization, project switching, shared PTY, host and service restarts and preserved authorization data after uninstall. |
| Archive contents | Marketplace, plugin and MCP manifests verified. Seven locked runtime dependencies and their license files retained. Optional CPU detection and vendored test fixtures excluded. Archive checks reject database, credential and private-key file names. The dependency audit reported zero known findings at build time. |
| Real Codex Desktop 26.1120.6357.0 | M0 verified the sidebar and project isolation. rc.3 could open the workbench in a draft chat before its workspace had persisted. rc.4 adds chat initialization and loaded the authorized SSH fixture in a real Desktop chat. When the fixture process stopped, the workbench reported a general connection error. After a restart of the fixture, a Desktop operator confirmed that the workbench worked and its broker showed a connected SSH session and echoed terminal input. rc.6 adds a specific message for connection refusal. Native IME composition, the exact shared model marker, native file round-trip verification and the full clean-profile Desktop flow still require recorded evidence. |
| Server compatibility | Authenticated SSH and SFTP loopback exercised using ssh2. The independent OpenSSH job passed against a loopback OpenSSH server with temporary keys. [CI run](https://github.com/laity007/codex-ssh-tunnel/actions/runs/46648430320) |
| Public release | Candidate is available locally. The stable version and public release are held until applicable acceptance evidence is complete. |

Windows DPAPI protects passwords, passphrases and the local service pairing key. A consistent backup and restore uses the same Windows account and device. Revocation applies to future operations and outstanding sessions. Remote commands and bytes that have already reached the server retain their effects.
