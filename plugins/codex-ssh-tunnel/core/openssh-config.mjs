import { open } from 'node:fs/promises'
import { homedir, userInfo } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { HostStoreError } from './host-store.mjs'

const maxConfigBytes = 256 * 1024
const supported = new Set(['hostname', 'user', 'port', 'identityfile'])
const connectionOptions = new Set([
  'proxyjump', 'proxycommand', 'canonicalizehostname', 'hostkeyalias', 'certificatefile',
  'identityagent', 'pkcs11provider', 'securitykeyprovider', 'hostname',
])

export async function inspectOpenSshFile(path) {
  if (typeof path !== 'string' || !isAbsolute(path)) throw new HostStoreError('INVALID_OPENSSH_CONFIG_PATH')
  const file = await open(path, 'r')
  try {
    const data = Buffer.alloc(maxConfigBytes + 1)
    const stat = await file.stat()
    if (!stat.isFile() || stat.size > maxConfigBytes) throw new HostStoreError('OPENSSH_CONFIG_TOO_LARGE')
    let size = 0
    while (size < data.length) {
      const { bytesRead } = await file.read(data, size, data.length - size, size)
      if (!bytesRead) break
      size += bytesRead
    }
    if (size > maxConfigBytes) throw new HostStoreError('OPENSSH_CONFIG_TOO_LARGE')
    return parseOpenSshConfig(new TextDecoder('utf-8', { fatal: true }).decode(data.subarray(0, size)))
  } finally { await file.close() }
}

export function parseOpenSshConfig(text, { profile = homedir(), defaultUser = userInfo().username } = {}) {
  const blocks = [{ patterns: ['*'], settings: [] }]
  const aliases = new Set()
  const warnings = []
  let current = blocks[0]
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    const parsed = line.trim().match(/^([a-z][a-z0-9]*)(?:\s*=\s*|\s+)(.*)$/i)
    if (!parsed) continue
    const keyword = parsed[1].toLowerCase()
    const tokens = tokenValues(parsed[2])
    const lineNumber = index + 1
    if (keyword === 'host') {
      current = { patterns: tokens.filter((item) => item.length <= 255), settings: [] }
      blocks.push(current)
      for (const item of current.patterns) {
        if (/^[A-Za-z0-9._-]+$/.test(item)) aliases.add(item)
      }
      if (blocks.length > 2500 || aliases.size > 500) throw new HostStoreError('OPENSSH_CONFIG_TOO_COMPLEX')
    } else if (keyword === 'match' || keyword === 'include') {
      warnings.push({ code: keyword.toUpperCase(), line: lineNumber })
      if (keyword === 'match') current = undefined
    } else if (current && tokens.length) {
      if (supported.has(keyword) || connectionOptions.has(keyword)) {
        current.settings.push({ keyword, value: tokens[0], line: lineNumber })
      }
    }
  }
  const entries = []
  for (const alias of aliases) {
    const values = new Map()
    const hostWarnings = [...warnings]
    const identities = []
    for (const block of blocks) {
      if (!matchesHost(block.patterns, alias)) continue
      for (const { keyword, value, line } of block.settings) {
        if (!supported.has(keyword)) {
          if (value.toLowerCase() !== 'none') hostWarnings.push({ code: keyword.toUpperCase(), line })
          continue
        }
        if (keyword === 'identityfile') {
          if (!identities.includes(value)) identities.push(value)
        } else if (!values.has(keyword)) values.set(keyword, { value, line })
      }
    }
    const configuredHost = values.get('hostname')?.value
    const host = configuredHost && !/[%$`]/.test(configuredHost) ? configuredHost : alias
    if (configuredHost && host !== configuredHost) hostWarnings.push({ code: 'HOSTNAME_TOKENS', line: values.get('hostname').line })
    const portText = values.get('port')?.value
    const port = portText && /^\d{1,5}$/.test(portText) ? Number(portText) : 22
    if (portText && (!/^\d{1,5}$/.test(portText) || port < 1 || port > 65535)) {
      hostWarnings.push({ code: 'INVALID_PORT', line: values.get('port').line })
    }
    const rawKey = identities[0]
    const identityFile = rawKey && !/[%$`]/.test(rawKey) ? normalizeIdentity(rawKey, profile) : ''
    if (rawKey && !identityFile) hostWarnings.push({ code: 'IDENTITYFILE_REVIEW' })
    if (identities.length > 1) hostWarnings.push({ code: 'MULTIPLE_IDENTITIES' })
    entries.push({
      alias, name: alias, host, username: values.get('user')?.value ?? defaultUser,
      port: port >= 1 && port <= 65535 ? port : 22, identityFile, warnings: hostWarnings,
    })
  }
  return { entries }
}

function normalizeIdentity(value, profile) {
  if (value.toLowerCase() === 'none') return ''
  if (isAbsolute(value)) return value
  if (/^~[\\/]/.test(value)) return join(profile, value.slice(2))
  return ''
}

function tokenValues(line) {
  const result = []
  const matches = line.matchAll(/"((?:[^"\\]|\\.)*)"|([^\s"#]+)|(#.*$)/g)
  for (const [, quoted, plain, comment] of matches) {
    if (comment) break
    result.push(quoted === undefined ? plain : quoted.replace(/\\(["\\])/g, '$1'))
  }
  return result
}

function matchesHost(patterns, alias) {
  let accept = false
  for (const pattern of patterns) {
    const negative = pattern.startsWith('!')
    if (!globMatches(negative ? pattern.slice(1) : pattern, alias)) continue
    if (negative) return false
    accept = true
  }
  return accept
}

function globMatches(pattern, alias) {
  pattern = pattern.toLowerCase()
  alias = alias.toLowerCase()
  let index = 0
  let point = 0
  let wildcard = -1
  let retry = 0
  while (index < alias.length) {
    if (pattern[point] === '?' || pattern[point] === alias[index]) {
      index++
      point++
    } else if (pattern[point] === '*') {
      wildcard = point++
      retry = index
    } else if (wildcard >= 0) {
      point = wildcard + 1
      index = ++retry
    } else return false
  }
  while (pattern[point] === '*') point++
  return point === pattern.length
}
