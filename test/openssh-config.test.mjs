import assert from 'node:assert/strict'
import { resolve, join } from 'node:path'
import test from 'node:test'
import { parseOpenSshConfig } from '../plugins/codex-ssh-tunnel/core/openssh-config.mjs'

test('OpenSSH preview imports basic directives in precedence order and reports unsupported routing', () => {
  const profile = resolve('fixture-home')
  const config = `
    Include conf.d/*
    Host project-* !project-other
        User operator
        IdentityFile "~/.ssh/Project Key"
    Host project-lab
        HostName lab.example.invalid   # preview only
        Port=2211
        IdentityFile ~/.ssh/secondary
        ProxyJump jump.example.invalid
    Match exec "never-execute"
        HostName ignored.example.invalid
    Host project-other archive
        User different
    Host *
        User default-fallback
        Port 2222
  `
  const { entries } = parseOpenSshConfig(config, { profile, defaultUser: 'fallback' })
  assert.deepEqual(entries.map(({ alias }) => alias), ['project-lab', 'project-other', 'archive'])
  assert.deepEqual(entries.map(({ username, port }) => [username, port]),
    [['operator', 2211], ['different', 2222], ['different', 2222]])
  assert.equal(entries[0].host, 'lab.example.invalid')
  assert.equal(entries[0].identityFile, join(profile, '.ssh', 'Project Key'))
  assert.deepEqual(entries[0].warnings.map(({ code }) => code),
    ['INCLUDE', 'MATCH', 'PROXYJUMP', 'MULTIPLE_IDENTITIES'])
})
