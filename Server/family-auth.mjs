import { createHash, randomBytes, scrypt, scryptSync, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import path from 'node:path'

const derive = promisify(scrypt)
// Match the secure production two-site cookie names. The localhost-only
// draft gateway uses a separate explicit cookie identity so its future
// HTTPS origin cannot overwrite either LIVE or TEST browser sessions.
export function familySessionCookieNameForPort(port) {
  return String(port) === '13002' ? '__Host-fc_test_session'
    : String(port) === '3001' ? '__Host-fc_live_session'
      : '__Host-fc_session'
}
// Preserve the production LIVE default (port 3001) whenever the port
// environment variable is omitted. The private gateway overrides this
// explicitly; the TEST port retains its own cookie.
const COOKIE_NAME = familySessionCookieNameForPort(
  process.env.FAMILY_CALENDAR_PORT ?? '3001'
)
const SESSION_MAX_AGE_MS = 180 * 24 * 60 * 60 * 1000
const TOUCH_INTERVAL_MS = 24 * 60 * 60 * 1000
const LOGIN_WINDOW_MS = 15 * 60 * 1000
const LOGIN_MAX_FAILURES = 10
const LOGIN_MAX_IDENTITIES = 512
const LOGIN_MAX_ACTIVE_CHECKS = 4
const loginFailures = new Map()
let activeLoginChecks = 0
const DUMMY_SALT = Buffer.from('2397717ca3b79d96e021601c529470bd', 'hex')
const SCRYPT_OPTIONS = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }

function sha256(value) {
  return createHash('sha256').update(value).digest('hex')
}

function normalizedUsername(value) {
  return typeof value === 'string' && /^[a-zA-Z0-9._-]{3,40}$/.test(value)
    ? value.toLowerCase()
    : null
}

export function hashFamilyPassword(password) {
  if (typeof password !== 'string' || password.length < 8 || password.length > 200) {
    throw new Error('Family account passwords must be 8–200 characters long.')
  }
  const salt = randomBytes(16)
  const digest = scryptSync(password, salt, 64, SCRYPT_OPTIONS)
  return 'scrypt-v1:' + salt.toString('hex') + ':' + digest.toString('hex')
}

export async function verifyFamilyPassword(password, stored) {
  if (typeof password !== 'string' || password.length > 200) return false
  const parts = typeof stored === 'string' ? stored.split(':') : []
  const valid = parts.length === 3 && parts[0] === 'scrypt-v1'
    && /^[a-f0-9]{32}$/.test(parts[1] ?? '')
    && /^[a-f0-9]{128}$/.test(parts[2] ?? '')
  const salt = valid ? Buffer.from(parts[1], 'hex') : DUMMY_SALT
  const expected = valid ? Buffer.from(parts[2], 'hex') : Buffer.alloc(64)
  const actual = await derive(password, salt, 64, SCRYPT_OPTIONS)
  return valid && timingSafeEqual(actual, expected)
}

export function createFamilyAuthTables(database) {
  database.exec([
    'CREATE TABLE IF NOT EXISTS family_users (',
    'id INTEGER PRIMARY KEY,',
    'username TEXT NOT NULL UNIQUE,',
    'display_name TEXT NOT NULL,',
    'password_hash TEXT NOT NULL,',
    "account_kind TEXT NOT NULL DEFAULT 'person' CHECK(account_kind IN ('person','hub')),",
    'disabled INTEGER NOT NULL DEFAULT 0',
    ') STRICT;',
    'CREATE TABLE IF NOT EXISTS family_sessions (',
    'id INTEGER PRIMARY KEY,',
    'user_id INTEGER NOT NULL REFERENCES family_users(id) ON DELETE CASCADE,',
    'token_hash TEXT NOT NULL UNIQUE,',
    'device_label TEXT NOT NULL,',
    'created_at INTEGER NOT NULL,',
    'last_seen_at INTEGER NOT NULL,',
    'expires_at INTEGER NOT NULL,',
    'revoked_at INTEGER',
    ') STRICT;',
    'CREATE INDEX IF NOT EXISTS family_sessions_user_idx ON family_sessions(user_id);',
    'CREATE INDEX IF NOT EXISTS family_sessions_expiry_idx ON family_sessions(expires_at);',
  ].join('\n'))
  // Old central identity databases created before hub-account roles should
  // retain all logins and sessions, never be dropped/rebuilt for this change.
  const columns = database.prepare('PRAGMA table_info(family_users)').all()
  if (!columns.some(column => column.name === 'account_kind')) {
    database.exec("ALTER TABLE family_users ADD COLUMN account_kind TEXT NOT NULL DEFAULT 'person' CHECK(account_kind IN ('person','hub'))")
  }
  // Additive, nullable session metadata: old trusted devices stay signed in.
  // A selected People profile is display metadata only, NEVER authorization.
  const sessionColumns = database.prepare('PRAGMA table_info(family_sessions)').all()
    .map(column => column.name)
  if (!sessionColumns.includes('selected_profile_kind')) {
    database.exec("ALTER TABLE family_sessions ADD COLUMN selected_profile_kind TEXT CHECK(selected_profile_kind IN ('home','person'))")
  }
  if (!sessionColumns.includes('selected_person_id')) {
    database.exec('ALTER TABLE family_sessions ADD COLUMN selected_person_id INTEGER')
  }
}

export function setFamilyAccount(database, username, displayName, password, { accountKind = 'person' } = {}) {
  if (!['person', 'hub'].includes(accountKind)) {
    throw new Error('A family account must represent a person or a household hub.')
  }
  const name = normalizedUsername(username)
  if (!name) throw new Error('Username must be 3–40 letters, digits, dots, dashes, or underscores.')
  if (typeof displayName !== 'string' || !displayName.trim() || displayName.trim().length > 80) {
    throw new Error('A display name of 1–80 characters is required.')
  }
  createFamilyAuthTables(database)
  const passwordHash = hashFamilyPassword(password)
  database.exec('BEGIN')
  try {
    const existing = database.prepare('SELECT id FROM family_users WHERE username = ?').get(name)
    if (existing) {
      database.prepare('UPDATE family_users SET display_name = ?, password_hash = ?, account_kind = ?, disabled = 0 WHERE id = ?')
        .run(displayName.trim(), passwordHash, accountKind, existing.id)
      // A password reset revokes all trusted devices.
      database.prepare('DELETE FROM family_sessions WHERE user_id = ?').run(existing.id)
    } else {
      database.prepare('INSERT INTO family_users(username, display_name, password_hash, account_kind) VALUES (?, ?, ?, ?)')
        .run(name, displayName.trim(), passwordHash, accountKind)
    }
    database.exec('COMMIT')
  } catch (error) {
    database.exec('ROLLBACK')
    throw error
  }
}

function cookieValue(request, cookieName = COOKIE_NAME) {
  const raw = request.headers.cookie
  if (typeof raw !== 'string') return null
  for (const part of raw.split(';')) {
    const split = part.indexOf('=')
    if (split === -1 || part.slice(0, split).trim() !== cookieName) continue
    const token = part.slice(split + 1).trim()
    return /^[a-f0-9]{64}$/.test(token) ? token : null
  }
  return null
}

function secureCookie(response, token, cookieName = COOKIE_NAME) {
  response.cookie(cookieName, token, {
    httpOnly: true,
    secure: true,
    sameSite: 'strict',
    path: '/',
    maxAge: SESSION_MAX_AGE_MS,
  })
}

function clearCookie(response, cookieName = COOKIE_NAME) {
  response.clearCookie(cookieName, {
    httpOnly: true,
    secure: true,
    sameSite: 'strict',
    path: '/',
  })
}

function isSameSecureOrigin(request) {
  const header = request.get('origin')
  const host = request.get('host')
  if (!header || !host) return false
  try {
    const origin = new URL(header)
    return origin.protocol === 'https:'
      && origin.host.toLowerCase() === host.toLowerCase()
      && origin.username === '' && origin.password === ''
  } catch {
    return false
  }
}

function securityHeaders(response) {
  response.set('Cache-Control', 'no-store')
  response.set('X-Content-Type-Options', 'nosniff')
  response.set('Strict-Transport-Security', 'max-age=31536000')
  response.set('Referrer-Policy', 'no-referrer')
  response.set('X-Frame-Options', 'DENY')
}

function getSession(database, request, response, touch = true, cookieName = COOKIE_NAME) {
  const token = cookieValue(request, cookieName)
  if (!token) return null
  const now = Date.now()
  const session = database.prepare([
    'SELECT s.id, s.user_id, s.device_label, s.last_seen_at, u.username, u.display_name, u.account_kind',
    'FROM family_sessions s JOIN family_users u ON u.id = s.user_id',
    'WHERE s.token_hash = ? AND s.revoked_at IS NULL AND s.expires_at > ? AND u.disabled = 0',
  ].join(' ')).get(sha256(token), now)
  if (!session) return null
  if (touch && now - session.last_seen_at > TOUCH_INTERVAL_MS) {
    database.prepare('UPDATE family_sessions SET last_seen_at = ?, expires_at = ? WHERE id = ?')
      .run(now, now + SESSION_MAX_AGE_MS, session.id)
    secureCookie(response, token, cookieName)
  }
  return session
}

function failuresFor(identity, now) {
  const existing = loginFailures.get(identity)
  if (existing && now - existing.started <= LOGIN_WINDOW_MS) {
    return { key: identity, record: existing }
  }

  loginFailures.delete(identity)

  // Keep arbitrary usernames from growing the in-memory map forever.
  if (loginFailures.size >= LOGIN_MAX_IDENTITIES) {
    for (const [key, record] of loginFailures) {
      if (now - record.started > LOGIN_WINDOW_MS) {
        loginFailures.delete(key)
      }
    }
  }

  // Under a large flood, new identities share a bounded overflow bucket.
  // Established identities retain their independent limits.
  const key = loginFailures.size >= LOGIN_MAX_IDENTITIES
    ? 'overflow'
    : identity

  let record = loginFailures.get(key)
  if (!record || now - record.started > LOGIN_WINDOW_MS) {
    record = { started: now, count: 0 }
    loginFailures.set(key, record)
  }

  return { key, record }
}

function safeDeviceLabel(value) {
  if (typeof value !== 'string') return 'Family device'
  const label = value.trim().replace(/[\x00-\x1f\x7f]/g, '')
  return label.slice(0, 60) || 'Family device'
}

export function installFamilyAuth(app, database, directory, mode = process.env.FAMILY_CALENDAR_AUTH_MODE ?? 'disabled',
  { cookieName = COOKIE_NAME, resolveDevicePersonName = null,
    resolveLockedPersonalProfileName = null, resolveSignedInLanding = null,
    denyPrivateGatewayKioskDeviceManagement = null } = {}) {
  // Deliberately restrict the override to the private authenticated gateway.
  // Other sites always use their own port-specific secure cookie name.
  if (cookieName !== COOKIE_NAME && cookieName !== '__Host-fc_gateway_session') {
    throw new Error('Unapproved session cookie name.')
  }
  // Cross-household Person display resolution may be configured only by the
  // private gateway. Installed TEST and LIVE keep their local People lookup.
  if (resolveDevicePersonName !== null &&
      (cookieName !== '__Host-fc_gateway_session' ||
       typeof resolveDevicePersonName !== 'function')) {
    throw new Error('Device Person resolver is restricted to the private gateway.')
  }
  if (resolveLockedPersonalProfileName !== null &&
      (cookieName !== '__Host-fc_gateway_session' || typeof resolveLockedPersonalProfileName !== 'function')) {
    throw new Error('Locked personal profile resolver is restricted to the private gateway.')
  }
  if (resolveSignedInLanding !== null &&
      (cookieName !== '__Host-fc_gateway_session' ||
       typeof resolveSignedInLanding !== 'function')) {
    throw new Error('Signed-in landing routing is restricted to the private gateway.')
  }
  if (denyPrivateGatewayKioskDeviceManagement !== null &&
      (cookieName !== '__Host-fc_gateway_session' ||
       typeof denyPrivateGatewayKioskDeviceManagement !== 'function')) {
    throw new Error('Private kiosk device-management gate is restricted to the gateway.')
  }
  if (!['required', 'disabled'].includes(mode)) {
    throw new Error('FAMILY_CALENDAR_AUTH_MODE must be required or disabled.')
  }
  if (mode === 'disabled') {
    app.get('/api/auth/status', (_request, response) => response.json({ enabled: false }))
    return
  }
  createFamilyAuthTables(database)
  const privateSession = (request, response) => getSession(database, request, response, true, cookieName)
  const uiFolder = path.join(directory, 'auth-ui')

  app.use((_request, response, next) => {
    securityHeaders(response)
    next()
  })

  const sendUi = (file) => (_request, response) => {
    response.set('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'")
    response.sendFile(path.join(uiFolder, file))
  }
  app.get('/login', (request, response) => {
    const session = privateSession(request, response)
    if (session) {
      if (resolveSignedInLanding !== null) {
        try {
          const target = resolveSignedInLanding(session)
          if (!['/', '/my-household', '/system-admin'].includes(target)) {
            return response.status(403).send('Account access unavailable.')
          }
          response.set('Cache-Control', 'no-store')
          return response.redirect(303, target)
        } catch (error) {
          console.error('Signed-in login destination unavailable:', error?.message)
          return response.status(503).send('Account routing temporarily unavailable.')
        }
      }
      return response.redirect(303, '/')
    }
    sendUi('login.html')(request, response)
  })
  app.get('/auth/login.js', sendUi('login.js'))
  app.get('/auth/account.js', sendUi('account.js'))
  app.get('/auth/styles.css', sendUi('styles.css'))

  app.get('/api/auth/status', (request, response) => {
    const session = privateSession(request, response)
    response.json({
      enabled: true,
      authenticated: Boolean(session),
      ...(resolveLockedPersonalProfileName !== null ? { personalProfileLocked: true } : {}),
      ...(session ? {
        displayName: session.display_name, username: session.username,
        accountKind: session.account_kind,
      } : {}),
    })
  })

  app.post('/api/auth/login', async (request, response) => {
    if (!isSameSecureOrigin(request)) {
      return response.status(403).json({ error: 'Secure same-origin login required.' })
    }

    const username = normalizedUsername(request.body?.username)
    const password = request.body?.password
    // Never trust user-supplied forwarded-IP headers for login throttling.
    // Use the same identity bucket regardless of whether the account exists.
    const identity = 'login:' + sha256(username ?? '#invalid')
    const now = Date.now()
    const { key, record: failures } = failuresFor(identity, now)

    if (failures.count >= LOGIN_MAX_FAILURES) {
      response.set('Retry-After', String(Math.max(
        1, Math.ceil((LOGIN_WINDOW_MS - (now - failures.started)) / 1000)
      )))
      return response.status(429).json({ error: 'Too many attempts. Try again later.' })
    }

    if (activeLoginChecks >= LOGIN_MAX_ACTIVE_CHECKS) {
      response.set('Retry-After', '1')
      return response.status(503).json({ error: 'Login is temporarily busy.' })
    }

    // Count before awaiting password hashing to prevent parallel bypasses.
    failures.count++

    if (!username || typeof password !== 'string' ||
        password.length < 1 || password.length > 200) {
      return response.status(401).json({ error: 'Incorrect username or password.' })
    }

    activeLoginChecks++
    try {
      const user = database.prepare(
        'SELECT id, username, display_name, password_hash FROM family_users WHERE username = ? AND disabled = 0'
      ).get(username)

      const valid = await verifyFamilyPassword(password, user?.password_hash)
      if (!user || !valid) {
        return response.status(401).json({ error: 'Incorrect username or password.' })
      }

      loginFailures.delete(key)

      const token = randomBytes(32).toString('hex')
      const expires = Date.now() + SESSION_MAX_AGE_MS

      database.prepare([
        'INSERT INTO family_sessions(user_id, token_hash, device_label, created_at, last_seen_at, expires_at)',
        'VALUES (?, ?, ?, ?, ?, ?)',
      ].join(' ')).run(
        user.id, sha256(token), safeDeviceLabel(request.body?.deviceLabel),
        now, now, expires
      )

      secureCookie(response, token, cookieName)
      response.json({ ok: true, displayName: user.display_name })
    } catch (error) {
      console.error(
        'Family authentication unavailable:',
        error instanceof Error ? error.message : 'unknown error'
      )
      response.status(503).json({ error: 'Login is temporarily unavailable.' })
    } finally {
      activeLoginChecks--
    }
  })

  app.use((request, response, next) => {
    // Health returns only generic process status. No other route is exempt.
    if (request.path === '/api/health' && (request.method === 'GET' || request.method === 'HEAD')) return next()
    const session = privateSession(request, response)
    if (!session) {
      if (request.path.startsWith('/api/')) return response.status(401).json({ error: 'Sign in required.' })
      if (request.method === 'GET' || request.method === 'HEAD') return response.redirect(303, '/login')
      return response.status(401).json({ error: 'Sign in required.' })
    }
    if (!['GET', 'HEAD'].includes(request.method) && !isSameSecureOrigin(request)) {
      return response.status(403).json({ error: 'Secure same-origin request required.' })
    }
    request.familyAccount = session
    next()
  })

  app.get('/account', sendUi('account.html'))

  app.post('/api/auth/logout', (request, response) => {
    database.prepare('UPDATE family_sessions SET revoked_at = ? WHERE id = ?')
      .run(Date.now(), request.familyAccount.id)
    clearCookie(response, cookieName)
    response.json({ ok: true })
  })

  // Only the authenticated current session may record its selected device
  // profile. It cannot edit another session, account, or security permissions.
  app.post('/api/auth/device-profile', (request, response) => {
    if (resolveLockedPersonalProfileName !== null) {
      return response.set('Cache-Control', 'no-store').status(403).json({
        error: 'Personal profiles are linked to the signed-in account. Sign out to switch accounts.',
      })
    }
    const selection = request.body
    const kind = selection?.kind
    if (kind !== 'home' && kind !== 'person') {
      return response.status(400).json({ error: 'Choose Home or an existing person profile.' })
    }
    let personId = null
    if (kind === 'person') {
      personId = selection?.personId
      if (!Number.isSafeInteger(personId) || personId <= 0) {
        return response.status(400).json({ error: 'Invalid person profile.' })
      }
      // This is only a device display choice, never permission to act as a
      // Person. The private gateway validates against the CURRENT household.
      let name
      try {
        name = resolveDevicePersonName === null
          ? database.prepare('SELECT name FROM people WHERE id = ?').get(personId)?.name
          : resolveDevicePersonName({
            serverVerifiedUserId: request.familyAccount.user_id, personId,
          })
      } catch (error) {
        console.error('Device profile resolution unavailable:', error?.message)
        return response.status(503).json({ error: 'Person profile temporarily unavailable.' })
      }
      if (typeof name !== 'string') {
        return response.status(400).json({ error: 'Person profile no longer exists.' })
      }
    }
    const saved = database.prepare([
      'UPDATE family_sessions SET selected_profile_kind = ?, selected_person_id = ?',
      'WHERE id = ? AND user_id = ? AND revoked_at IS NULL AND expires_at > ?',
    ].join(' ')).run(kind, personId, request.familyAccount.id, request.familyAccount.user_id, Date.now())
    if (saved.changes !== 1) return response.status(401).json({ error: 'Session expired.' })
    response.json({ ok: true })
  })

  app.get('/api/auth/devices', (request, response) => {
    if (denyPrivateGatewayKioskDeviceManagement?.(request.familyAccount)) {
      return response.status(403).json({ error: 'Shared Home cannot manage account devices.' })
    }
    try {
    const sessions = database.prepare([
      'SELECT id, device_label, created_at, last_seen_at, expires_at, selected_profile_kind, selected_person_id FROM family_sessions',
      'WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ?',
      'ORDER BY last_seen_at DESC',
    ].join(' ')).all(request.familyAccount.user_id, Date.now())
    const personName = resolveDevicePersonName === null &&
      sessions.some(session => session.selected_profile_kind === 'person')
      ? database.prepare('SELECT name FROM people WHERE id = ?') : null
    const lockedName = resolveLockedPersonalProfileName === null ? null :
      resolveLockedPersonalProfileName({ serverVerifiedUserId: request.familyAccount.user_id })
    response.json({
      devices: sessions.map((session) => ({
        id: session.id,
        label: session.device_label,
        createdAt: session.created_at,
        lastSeenAt: session.last_seen_at,
        current: session.id === request.familyAccount.id,
        selectedProfile: resolveLockedPersonalProfileName !== null ? lockedName : session.selected_profile_kind === 'home'
          ? 'Home'
          : session.selected_profile_kind === 'person'
            ? resolveDevicePersonName === null
              ? personName.get(session.selected_person_id)?.name ?? null
              : resolveDevicePersonName({
                serverVerifiedUserId: request.familyAccount.user_id,
                personId: session.selected_person_id,
              })
              ?? null
            : null,
      })),
    })
    } catch (error) {
      console.error('Trusted device profile list unavailable:', error?.message)
      response.status(503).json({ error: 'Trusted devices temporarily unavailable.' })
    }
  })

  app.post('/api/auth/devices/:id/revoke', (request, response) => {
    if (denyPrivateGatewayKioskDeviceManagement?.(request.familyAccount)) {
      return response.status(403).json({ error: 'Shared Home cannot revoke account devices.' })
    }
    const id = Number(request.params.id)
    if (!Number.isSafeInteger(id) || id < 1) return response.status(400).json({ error: 'Invalid device.' })
    const result = database.prepare([
      'UPDATE family_sessions SET revoked_at = ?',
      'WHERE id = ? AND user_id = ? AND revoked_at IS NULL',
    ].join(' ')).run(Date.now(), id, request.familyAccount.user_id)
    if (result.changes !== 1) return response.status(404).json({ error: 'Device not found.' })
    if (id === request.familyAccount.id) clearCookie(response, cookieName)
    response.json({ ok: true })
  })
}
