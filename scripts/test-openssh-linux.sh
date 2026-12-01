#!/usr/bin/env bash
set -euo pipefail

username="$(id -un)"
login_directory="$(getent passwd "$username" | cut -d: -f6)"
fixture="$(mktemp -d "$login_directory/.codex-ssh-fixture.XXXXXX")"
stop_fixture() {
  if test -s "$fixture/sshd.pid"; then
    sudo kill "$(cat "$fixture/sshd.pid")" 2>/dev/null || true
  fi
  rm -r -- "$fixture"
}
trap stop_fixture EXIT

port="$(node --input-type=module -e 'import {createServer} from "node:net"; const server=createServer(); server.listen(0,"127.0.0.1",()=>{ console.log(server.address().port);server.close() })')"
ssh-keygen -q -t ed25519 -N '' -f "$fixture/host"
ssh-keygen -q -t ed25519 -N '' -f "$fixture/client"
cp "$fixture/client.pub" "$fixture/authorized_keys"
chmod 600 "$fixture/authorized_keys"
mkdir "$fixture/project" "$fixture/remote"
sudo install -d -m 0755 /run/sshd
cat >"$fixture/sshd_config" <<CONFIG
Port $port
ListenAddress 127.0.0.1
HostKey $fixture/host
PidFile $fixture/sshd.pid
AllowUsers $username
AuthorizedKeysFile $fixture/authorized_keys
PubkeyAuthentication yes
PasswordAuthentication no
KbdInteractiveAuthentication no
AuthenticationMethods publickey
PermitRootLogin no
UsePAM yes
StrictModes yes
DisableForwarding yes
Subsystem sftp internal-sftp
CONFIG
sudo /usr/sbin/sshd -t -f "$fixture/sshd_config"
sudo /usr/sbin/sshd -f "$fixture/sshd_config"
/usr/sbin/sshd -V
CODEX_SSH_OPENSSH_FIXTURE="$fixture" CODEX_SSH_OPENSSH_PORT="$port" \
  CODEX_SSH_OPENSSH_USER="$username" npm test
