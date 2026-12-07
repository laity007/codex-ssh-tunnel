# Codex SSH Tunnel for Windows

This package adds a project-scoped SSH workbench to Codex. The side tab has a shared xterm terminal and local/remote file panes. A separate Windows manager controls saved hosts, credentials and project access.

## Install

Install Node.js 22.13 or newer. The Windows installer finds Node.js in standard installation locations or on PATH and saves its absolute path for Codex. Run the installer again if Node.js moves to a different path. Use a Codex CLI build with local marketplace support and sign in to Desktop. Extract the entire ZIP into a Windows user folder you plan to keep.

In the extracted directory, run these commands in PowerShell.

```powershell
& .\Install-Windows.ps1
& .\Open-Manager.ps1
```

If the Desktop-bundled Codex CLI is outside PATH, pass its absolute path to both scripts with `-CodexExecutable`. `Open-Manager.ps1 -Language zh` selects Chinese. The workbench supports English and Chinese and offers a language control.

## Grant access and connect

1. In the local manager, create a host using its direct address, port and SSH user. Choose a key file or enter a password. A key passphrase is stored with Windows DPAPI for the current account. Basic OpenSSH configuration can be previewed before copying its fields to the form.
2. Choose the project folder that you opened in Codex and grant it access. The first test connection reports the host fingerprint. Verify it against a trusted source and approve it in the manager. Run the connection test again.
3. Start a new local chat in that project and open **SSH Workbench** from the side pane’s new-tab menu. On compatible Codex builds, the workbench identifies the selected project before you send a message and shows its current grants. Open **Project Access** to change grants and confirm the change in the Windows dialog. To connect, select an authorized host, then open **Terminal** for the shared shell or **Files** for SFTP.
4. In **Files**, select a local or remote file. Use the corresponding transfer button or drag to the opposite pane. Confirm the displayed destination. The workbench reports transferred bytes and offers cancellation.
5. In the same chat you can ask Codex to list the project's SSH hosts or use an approved SSH session. A different project uses its own grants. Revoke an existing grant from the manager to close its sessions and cancel active operations.

## Troubleshoot

| Symptom | Action |
|---|---|
| Desktop restarted | Use the side pane’s new-tab menu to reopen **SSH Workbench** if the tab is closed. Codex controls opening the tab. The plugin starts automatically when Codex loads it. |
| Workbench is missing | Open a new local project chat and check the side pane’s new-tab menu. Verify that the plugin is enabled, the marketplace is registered and Node.js 22.13 or newer is installed. Existing chats can retain a prior tool catalog. |
| The workbench asks to initialize this chat | This Codex build has not supplied a verified project directory for the new chat. Select the intended local project, send the first message in that chat and refresh. The Windows manager can grant access to a selected project folder without a chat message. |
| The project has no authorized hosts | Check the actual project folder in Codex and the matching grant in the Windows manager. A separate worktree has its own grant. |
| The host fingerprint changed | Verify the new fingerprint independently and review the pending entry in the manager before connecting. |
| The SSH service restarted | Open a new SSH session. Hosts, trust and grants persist. SSH sessions and transient transfer progress are held in the running service. |
| A download failed | The original target is preserved on failure or cancellation. Abrupt process termination can leave a temporary `.codex-ssh-*.part` in its destination folder. Review these files with the plugin stopped before removing one. |
| An upload failed | Check the remote destination before retrying. A partial remote result may exist. |

## Upgrade and uninstall

Finish transfers and quit Codex Desktop and the local SSH manager before upgrading. The installer stops the old local SSH service when switching package directories. Start a new SSH session after reopening Codex.

Extract the new package to a new directory and run its installer. Keep the old directory until the new install is confirmed. To roll back, quit Codex Desktop and the manager again, run `Uninstall-Windows.ps1` from the newer package, then run `Install-Windows.ps1` from the previous one. Use the database backup for that version if the schema changed.

To back up the database, quit Codex Desktop and the manager, then run the command below from the extracted package. Once the service stops, copy `%USERPROFILE%\AppData\Local\codex-ssh-tunnel\hosts.sqlite` to a backup folder. To restore it, stop the service again, keep a copy of the current database, then replace it with the matching backup. Keep backups on the same Windows account and device for DPAPI credentials.

```powershell
node.exe .\plugins\codex-ssh-tunnel\core\stop-broker.mjs
```

```powershell
& .\Uninstall-Windows.ps1
```

The script stops the local SSH service, removes the Codex plugin, and unregisters its marketplace. The extracted distribution and the local host data remain available to the user. The local database is stored under the account's `AppData\Local\codex-ssh-tunnel` directory. If you want to erase the saved hosts, grants, and encrypted credentials, remove that data separately after making any needed backup. Private keys are stored as file references and remain wherever you originally saved them.

## Release compatibility

The tested automated environment is Windows 10 19045, Codex CLI 0.171.0-alpha.13.2 and Node.js 24.22.3. The suite installs into a temporary Codex configuration and exercises authorization, SSH terminal, SFTP and uninstall against a loopback SSH server. The package contains its JavaScript dependencies and license notices. The optional ssh2 CPU-detection addon is excluded. The project tracks real Codex Desktop acceptance and independent Linux/OpenSSH certification separately in the release record.

Project detection before the first message uses the local project context supplied by Codex. It has been verified with Codex CLI 0.171.0-alpha.13.2 and 0.174.0-alpha.17. If that context is unavailable, the workbench can identify the project once Codex has saved the chat.
