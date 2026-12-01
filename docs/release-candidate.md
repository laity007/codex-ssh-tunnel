# Windows release candidate

The local candidate is **1.0.0-rc.4**. See the [Windows user guide](windows-user-guide.md) for installation, host setup, recovery, upgrade and uninstall. The Windows ZIP contains its dependency inventory, license files, upstream attribution and three local setup scripts.

## Build and verify

```powershell
npm ci --ignore-scripts
powershell.exe -NoProfile -File .\scripts\Package-Windows.ps1
```

Run `npm test` to verify from source. To verify a specific archive, extract it, set the task-scoped `CODEX_SSH_TUNNEL_TEST_MARKETPLACE` environment variable to its expanded directory, and run `npm test`. The integration test uses that directory as its marketplace. It starts an isolated Codex App Server with a temporary Codex home and separate local account data paths.

The archived Windows candidate has SHA-256:

```text
4dba238e3b12567be4982785e281955f87d6abd1201421d2ba71dec7284ccd01
```

## Release checks

| Scope | Evidence |
|---|---|
| Windows 10 19045, Node.js 24.22.3, Codex CLI 0.171.0-alpha.13.2 | 20 tests pass using the expanded candidate. The actual installer and uninstaller run in the isolated user configuration. The test verifies SSH, SFTP, authorization, project switching, shared PTY, host and service restarts and preserved authorization data after uninstall. |
| Archive contents | Marketplace, plugin and MCP manifests verified. Seven locked runtime dependencies and their license files retained. Optional CPU detection and vendored test fixtures excluded. Archive checks reject database, credential and private-key file names. The dependency audit reported zero known findings at build time. |
| Real Codex Desktop 26.1120.6357.0 | M0 native sidebar and two-project isolation are verified. The rc.3 workbench rendered in Desktop and reached the project identity check. A draft chat cannot resolve its persisted workspace before the first message. rc.4 distinguishes that condition, offers initialization and verifies the safe pre-message/post-message behavior in the App Server test. Native shared shell, IME, SFTP flow and clean Desktop-user setup still have a separate acceptance requirement. |
| Server compatibility | Authenticated SSH and SFTP loopback exercised using ssh2. The Linux verification workflow uses an independent loopback OpenSSH server with temporary keys to check the same protocol against OpenSSH. |
| Public release | Candidate is available locally. The stable version and public release are held until applicable acceptance evidence is complete. |

Windows DPAPI protects passwords, passphrases and the local service pairing key. A consistent backup and restore uses the same Windows account and device. Revocation applies to future operations and outstanding sessions. Remote commands and bytes that have already reached the server retain their effects.
