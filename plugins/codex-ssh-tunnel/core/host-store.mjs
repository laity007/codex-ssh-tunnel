import { createHash, randomUUID } from 'node:crypto'
import { isAbsolute } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const fingerprintPattern = /^SHA256:[A-Za-z0-9+/]{43}$/
const challengeLifetimeMs = 5 * 60 * 1000
const schemaVersion = 2
const hostSummaryFields = `
  h.id, h.name, h.address AS host, h.port, h.username,
  h.auth_method AS authMethod, h.fingerprint IS NOT NULL AS trusted
`

export class HostStoreError extends Error {
  constructor(code, message = code) {
    super(message)
    this.code = code
  }
}

export class HostStore {
  constructor(path, { readOnly = false } = {}) {
    this.db = new DatabaseSync(path, { readOnly })
    try {
      this.db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000;')
      if (readOnly) {
        if (this.db.prepare('PRAGMA user_version').get().user_version !== schemaVersion) {
          throw new HostStoreError('STORE_VERSION_UNSUPPORTED')
        }
        return
      }
      this.transaction(() => {
        const version = this.db.prepare('PRAGMA user_version').get().user_version
        if (version === schemaVersion) return
        if (version !== 0 && version !== 1) throw new HostStoreError('STORE_VERSION_UNSUPPORTED')
        if (version === 0) this.db.exec(`
          CREATE TABLE hosts (
            id TEXT PRIMARY KEY NOT NULL,
            name TEXT NOT NULL,
            address TEXT NOT NULL,
            port INTEGER NOT NULL CHECK (port BETWEEN 1 AND 65535),
            username TEXT NOT NULL,
            auth_method TEXT NOT NULL CHECK (auth_method IN ('key', 'password')),
            identity_file TEXT,
            secret BLOB,
            fingerprint TEXT,
            endpoint_version INTEGER NOT NULL DEFAULT 1
          ) STRICT;
          CREATE TABLE grants (
            project_root TEXT NOT NULL,
            host_id TEXT NOT NULL REFERENCES hosts(id) ON DELETE CASCADE,
            token TEXT NOT NULL UNIQUE,
            PRIMARY KEY (project_root, host_id)
          ) STRICT;
          CREATE TABLE challenges (
            id TEXT PRIMARY KEY NOT NULL,
            project_root TEXT NOT NULL,
            host_id TEXT NOT NULL,
            endpoint_version INTEGER NOT NULL,
            fingerprint TEXT NOT NULL,
            expires_ms INTEGER NOT NULL,
            UNIQUE (project_root, host_id, fingerprint),
            FOREIGN KEY (project_root, host_id) REFERENCES grants(project_root, host_id) ON DELETE CASCADE
          ) STRICT;
        `)
        this.db.exec(`
          CREATE TABLE settings (name TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL) STRICT;
          PRAGMA user_version = 2;
        `)
      })
    } catch (error) {
      this.db.close()
      throw error
    }
  }

  close() {
    this.db.close()
  }

  getSetting(name) {
    return this.db.prepare('SELECT value FROM settings WHERE name = ?').get(name)?.value
  }

  setSetting(name, value) {
    if (value === null || value === undefined) {
      this.db.prepare('DELETE FROM settings WHERE name = ?').run(name)
      return
    }
    this.db.prepare(`
      INSERT INTO settings (name, value) VALUES (?, ?)
      ON CONFLICT(name) DO UPDATE SET value = excluded.value
    `).run(name, String(value))
  }

  getCodexExecutable() {
    return this.getSetting('codexExecutable')
  }

  getBrokerKey() {
    const row = this.db.prepare("SELECT value FROM settings WHERE name = 'brokerKey'").get()
    return row && Buffer.from(row.value, 'base64')
  }

  initializeBrokerKey(protectedKey) {
    this.db.prepare(`
      INSERT INTO settings (name, value) VALUES ('brokerKey', ?)
      ON CONFLICT(name) DO NOTHING
    `).run(Buffer.from(protectedKey).toString('base64'))
    return this.getBrokerKey()
  }

  setCodexExecutable(path) {
    if (typeof path !== 'string' || !isAbsolute(path)) throw new TypeError('Expected an absolute Codex path')
    this.setSetting('codexExecutable', path)
  }

  transaction(operation) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = operation()
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  saveHost(input, protectedSecret, { expectedEndpointVersion = null } = {}) {
    const { name, host, port, username, authMethod, identityFile } = normalizeHost(input)
    if (protectedSecret != null && !(protectedSecret instanceof Uint8Array)) {
      throw new TypeError('Expected protected credential bytes')
    }
    return this.transaction(() => {
      if (input.id === undefined) {
        const id = randomUUID()
        this.db.prepare(`
          INSERT INTO hosts (id, name, address, port, username, auth_method, identity_file, secret)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `).run(id, name, host, port, username, authMethod, identityFile, protectedSecret ?? null)
        return id
      }

      const old = this.db.prepare('SELECT * FROM hosts WHERE id = ?').get(input.id)
      if (!old) throw new HostStoreError('HOST_NOT_FOUND')
      if (expectedEndpointVersion != null && old.endpoint_version !== expectedEndpointVersion) {
        throw new HostStoreError('HOST_CONFLICT', 'Host settings changed before save.')
      }
      const newEndpoint = old.address !== host || old.port !== port || old.username !== username
      const newAuth = old.auth_method !== authMethod || old.identity_file !== identityFile
      const connectionChanged = newEndpoint || newAuth || protectedSecret !== undefined
      const secret = protectedSecret === undefined ? (newAuth ? null : old.secret) : protectedSecret
      this.db.prepare(`
        UPDATE hosts SET name = ?, address = ?, port = ?, username = ?, auth_method = ?,
          identity_file = ?, secret = ?, fingerprint = ?, endpoint_version = ?
        WHERE id = ?
      `).run(name, host, port, username, authMethod, identityFile, secret,
        newEndpoint ? null : old.fingerprint, old.endpoint_version + Number(connectionChanged), old.id)
      if (connectionChanged) this.db.prepare('DELETE FROM challenges WHERE host_id = ?').run(old.id)
      return old.id
    })
  }

  deleteHost(hostId) {
    return Boolean(this.db.prepare('DELETE FROM hosts WHERE id = ?').run(hostId).changes)
  }

  listManagedHosts() {
    return this.db.prepare(`
      SELECT ${hostSummaryFields}, h.identity_file AS identityFile, h.secret IS NOT NULL AS hasSecret,
        h.fingerprint, h.endpoint_version AS endpointVersion
      FROM hosts h ORDER BY h.name, h.id
    `).all().map(toManagedHost)
  }

  listManagedSnapshot(projectRoot = null) {
    if (projectRoot !== null && !isAbsolute(projectRoot)) {
      throw new TypeError('Expected a canonical project directory')
    }
    const hosts = this.db.prepare(`
      SELECT ${hostSummaryFields}, h.identity_file AS identityFile, h.secret IS NOT NULL AS hasSecret,
        h.fingerprint, h.endpoint_version AS endpointVersion,
        (SELECT COUNT(*) FROM grants g WHERE g.host_id = h.id) AS grantsCount
      FROM hosts h ORDER BY h.name, h.id
    `).all()
    const grantedIds = projectRoot === null ? new Set() : new Set(
      this.db.prepare('SELECT host_id AS id FROM grants WHERE project_root = ?').all(projectRoot).map(({ id }) => id),
    )
    return {
      projectRoot,
      grantToken: projectRoot === null ? null : this.projectGrantToken(projectRoot),
      hosts: hosts.map((row) => ({
        ...toManagedHost(row),
        endpointVersion: row.endpointVersion,
        grantsCount: row.grantsCount,
        ...(projectRoot === null ? {} : { grantedToCurrent: grantedIds.has(row.id) }),
      })),
    }
  }

  hostImpact(hostId) {
    const row = this.db.prepare(`
      SELECT ${hostSummaryFields}, h.identity_file AS identityFile, h.secret IS NOT NULL AS hasSecret,
        h.fingerprint, h.endpoint_version AS endpointVersion
      FROM hosts h WHERE h.id = ?
    `).get(hostId)
    if (!row) throw new HostStoreError('HOST_NOT_FOUND')
    const grants = this.listGrants(hostId)
    return { ...toManagedHost(row), endpointVersion: row.endpointVersion, grants, grantsCount: grants.length }
  }

  projectGrantToken(projectRoot) {
    if (!isAbsolute(projectRoot)) throw new TypeError('Expected a canonical project directory')
    const ids = this.db.prepare('SELECT host_id AS id FROM grants WHERE project_root = ? ORDER BY host_id')
      .all(projectRoot).map(({ id }) => id)
    return createHash('sha256').update(JSON.stringify(ids)).digest('hex')
  }

  applyProjectGrants(projectRoot, {
    grantHostIds = [], revokeHostIds = [], expectedGrantToken = null, expectedHostVersions = null,
  } = {}) {
    if (!isAbsolute(projectRoot)) throw new TypeError('Expected a canonical project directory')
    const grants = [...new Set(grantHostIds)]
    const revokes = [...new Set(revokeHostIds)]
    const revokeSet = new Set(revokes)
    if (grants.some((id) => revokeSet.has(id))) {
      throw new HostStoreError('INVALID_GRANT_DIFF')
    }
    return this.transaction(() => {
      if (expectedGrantToken != null && this.projectGrantToken(projectRoot) !== expectedGrantToken) {
        throw new HostStoreError('GRANT_CONFLICT', 'Project authorizations changed before save.')
      }
      const touchedIds = [...new Set([...grants, ...revokes])]
      for (const hostId of touchedIds) {
        const row = this.db.prepare('SELECT id, endpoint_version AS version FROM hosts WHERE id = ?').get(hostId)
        if (!row) {
          if (grants.includes(hostId) || (expectedHostVersions && Object.hasOwn(expectedHostVersions, hostId))) {
            throw new HostStoreError('HOST_NOT_FOUND')
          }
          continue
        }
        if (expectedHostVersions && Object.hasOwn(expectedHostVersions, hostId) &&
            row.version !== expectedHostVersions[hostId]) {
          throw new HostStoreError('HOST_CONFLICT', 'Host settings changed before save.')
        }
      }
      const insertGrant = this.db.prepare(`
        INSERT INTO grants (project_root, host_id, token) VALUES (?, ?, ?)
        ON CONFLICT(project_root, host_id) DO NOTHING
      `)
      const deleteGrant = this.db.prepare('DELETE FROM grants WHERE project_root = ? AND host_id = ?')
      let grantedCount = 0
      let revokedCount = 0
      for (const hostId of grants) {
        grantedCount += insertGrant.run(projectRoot, hostId, randomUUID()).changes
      }
      for (const hostId of revokes) {
        revokedCount += deleteGrant.run(projectRoot, hostId).changes
      }
      return {
        projectRoot,
        granted: grants,
        revoked: revokes,
        grantedCount,
        revokedCount,
        grantToken: this.projectGrantToken(projectRoot),
      }
    })
  }

  managedConnectionTarget(hostId) {
    const row = this.db.prepare(`
      SELECT id, name, address AS host, port, username, auth_method AS authMethod,
        identity_file AS identityFile, secret, fingerprint, endpoint_version AS version
      FROM hosts WHERE id = ?
    `).get(hostId)
    if (!row) throw new HostStoreError('HOST_NOT_FOUND')
    return row
  }

  confirmHostFingerprint(hostId, expectedEndpointVersion, fingerprint) {
    if (!fingerprintPattern.test(fingerprint)) throw new HostStoreError('INVALID_FINGERPRINT')
    return this.transaction(() => {
      const row = this.db.prepare('SELECT id, fingerprint, endpoint_version AS version FROM hosts WHERE id = ?')
        .get(hostId)
      if (!row || row.version !== expectedEndpointVersion) {
        throw new HostStoreError('FINGERPRINT_CHALLENGE_UNAVAILABLE')
      }
      if (row.fingerprint !== fingerprint) {
        this.db.prepare('UPDATE hosts SET fingerprint = ?, endpoint_version = endpoint_version + 1 WHERE id = ?')
          .run(fingerprint, hostId)
        this.db.prepare('DELETE FROM challenges WHERE host_id = ?').run(hostId)
        return { id: hostId, fingerprint, endpointVersion: row.version + 1 }
      }
      this.db.prepare('DELETE FROM challenges WHERE host_id = ?').run(hostId)
      return { id: hostId, fingerprint, endpointVersion: row.version }
    })
  }

  listHosts(projectRoot) {
    return this.db.prepare(`
      SELECT ${hostSummaryFields} FROM grants g JOIN hosts h ON h.id = g.host_id
      WHERE g.project_root = ? ORDER BY h.name, h.id
    `).all(projectRoot).map(toHostSummary)
  }

  listGrants(hostId) {
    return this.db.prepare('SELECT project_root AS root FROM grants WHERE host_id = ? ORDER BY root').all(hostId)
      .map(({ root }) => root)
  }

  grant(projectRoot, hostId) {
    if (!isAbsolute(projectRoot)) throw new TypeError('Expected a canonical project directory')
    return this.transaction(() => {
      if (!this.db.prepare('SELECT id FROM hosts WHERE id = ?').get(hostId)) {
        throw new HostStoreError('HOST_NOT_FOUND')
      }
      this.db.prepare(`
        INSERT INTO grants (project_root, host_id, token) VALUES (?, ?, ?)
        ON CONFLICT(project_root, host_id) DO NOTHING
      `).run(projectRoot, hostId, randomUUID())
    })
  }

  revoke(projectRoot, hostId) {
    return Boolean(this.db.prepare('DELETE FROM grants WHERE project_root = ? AND host_id = ?')
      .run(projectRoot, hostId).changes)
  }

  connection(projectRoot, hostId) {
    const row = this.db.prepare(`
      SELECT h.id, h.address AS host, h.port, h.username, h.auth_method AS authMethod,
        h.identity_file AS identityFile, h.secret, h.fingerprint, h.endpoint_version AS version, g.token
      FROM grants g JOIN hosts h ON h.id = g.host_id WHERE g.project_root = ? AND h.id = ?
    `).get(projectRoot, hostId)
    if (!row) throw new HostStoreError('HOST_NOT_AUTHORIZED')
    return { ...row, projectRoot }
  }

  recheck(lease) {
    const current = this.connection(lease.projectRoot, lease.id)
    if (current.token !== lease.token || current.version !== lease.version) {
      throw new HostStoreError('HOST_AUTHORIZATION_CHANGED')
    }
    return current
  }

  observeFingerprint(lease, fingerprint, now = Date.now()) {
    if (!fingerprintPattern.test(fingerprint)) throw new HostStoreError('INVALID_FINGERPRINT')
    return this.transaction(() => {
      const current = this.recheck(lease)
      if (current.fingerprint === fingerprint) return { status: 'TRUSTED' }
      this.db.prepare('DELETE FROM challenges WHERE expires_ms <= ?').run(now)
      const existing = this.db.prepare(`
        SELECT id FROM challenges WHERE project_root = ? AND host_id = ? AND fingerprint = ?
      `).get(current.projectRoot, current.id, fingerprint)
      const challengeId = existing?.id ?? randomUUID()
      if (!existing) {
        this.db.prepare(`
          INSERT INTO challenges (id, project_root, host_id, endpoint_version, fingerprint, expires_ms)
          VALUES (?, ?, ?, ?, ?, ?)
        `).run(challengeId, current.projectRoot, current.id, current.version, fingerprint, now + challengeLifetimeMs)
      }
      return { status: current.fingerprint ? 'HOST_KEY_CHANGED' : 'HOST_KEY_UNCONFIRMED', challengeId }
    })
  }

  pendingFingerprints(now = Date.now()) {
    return this.db.prepare(`
      SELECT c.id, c.project_root AS projectRoot, h.name, h.address AS host, h.port,
        c.fingerprint, h.fingerprint AS previousFingerprint
      FROM challenges c JOIN hosts h ON h.id = c.host_id
      WHERE c.expires_ms > ? AND c.endpoint_version = h.endpoint_version
      ORDER BY c.expires_ms
    `).all(now).map((row) => ({ ...row }))
  }

  confirmFingerprint(id, fingerprint, now = Date.now()) {
    this.transaction(() => {
      const challenge = this.db.prepare(`
        SELECT c.host_id AS hostId, c.fingerprint FROM challenges c JOIN hosts h ON h.id = c.host_id
        WHERE c.id = ? AND c.expires_ms > ? AND c.endpoint_version = h.endpoint_version
      `).get(id, now)
      if (!challenge || challenge.fingerprint !== fingerprint) {
        throw new HostStoreError('FINGERPRINT_CHALLENGE_UNAVAILABLE')
      }
      this.db.prepare('UPDATE hosts SET fingerprint = ?, endpoint_version = endpoint_version + 1 WHERE id = ?')
        .run(fingerprint, challenge.hostId)
      this.db.prepare('DELETE FROM challenges WHERE host_id = ?').run(challenge.hostId)
    })
  }

  declineFingerprint(id) {
    return Boolean(this.db.prepare('DELETE FROM challenges WHERE id = ?').run(id).changes)
  }
}

function normalizeHost({ name, host, port = 22, username, authMethod = 'key', identityFile }) {
  for (const value of [name, host, username]) {
    if (typeof value !== 'string' || !value.trim() || value.length > 255 || /[\x00-\x1f\x7f]/.test(value)) {
      throw new HostStoreError('INVALID_HOST', 'Name, address and user are required.')
    }
  }
  const address = host.trim()
  if (/[\s/\\]/.test(address) || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new HostStoreError('INVALID_HOST', 'Use a host name or IP address and a port from 1 to 65535.')
  }
  if (authMethod !== 'key' && authMethod !== 'password') throw new HostStoreError('INVALID_AUTH_METHOD')
  if (authMethod === 'key' && (typeof identityFile !== 'string' || !isAbsolute(identityFile) ||
      /[\x00-\x1f\x7f]/.test(identityFile))) {
    throw new HostStoreError('INVALID_IDENTITY_FILE', 'Choose an absolute private key path.')
  }
  return {
    name: name.trim(), host: address, port, username: username.trim(), authMethod,
    identityFile: authMethod === 'key' ? identityFile : null,
  }
}

function toHostSummary(row) {
  return { ...row, trusted: Boolean(row.trusted) }
}

function toManagedHost(row) {
  return { ...toHostSummary(row), hasSecret: Boolean(row.hasSecret) }
}
