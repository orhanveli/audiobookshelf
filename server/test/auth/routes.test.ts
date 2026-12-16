import { describe, expect, test } from 'bun:test'
import { BASE, legacyTokens, login, logPrefix, logs, makeApp, post, useTempDir } from './helpers'

useTempDir()

const cookieOf = (res: Response, name: string) => res.headers.getSetCookie().find((c) => c.startsWith(`${name}=`))
const valueOf = (cookie: string) => decodeURIComponent(cookie.split(';')[0]!.split('=').slice(1).join('='))
const get = (app: Awaited<ReturnType<typeof makeApp>>['app'], path: string, headers: Record<string, string> = {}) => app.request(`${BASE}${path}`, { headers })

describe('POST /login', () => {
  test('serverSettings is toJSONForBrowser: the token secret and the OIDC client secret never reach the client', async () => {
    const { app, deps } = await makeApp()
    Object.assign(deps.settings.serverSettings, { authOpenIDClientID: 'oidc-client-id', authOpenIDClientSecret: 'oidc-client-secret' })
    const res = await login(app, 'user')
    const text = await res.text()
    for (const secret of [deps.settings.serverSettings.tokenSecret, 'oidc-client-id', 'oidc-client-secret']) expect(text).not.toContain(secret)
    expect(JSON.parse(text).serverSettings).toEqual(deps.settings.toJSONForBrowser())
  })

  test('success: legacy payload shape, key order, access token in body, refresh token only in the cookie', async () => {
    const { app, deps } = await makeApp()
    const res = await login(app, 'user')
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('application/json; charset=utf-8')
    expect(res.headers.get('etag')).toStartWith('W/"')
    const body = (await res.json()) as any
    expect(Object.keys(body)).toEqual(['user', 'userDefaultLibraryId', 'serverSettings', 'ereaderDevices', 'Source'])
    expect(Object.keys(body.user)).toEqual([
      'id', 'username', 'email', 'type', 'token', 'mediaProgress', 'seriesHideFromContinueListening', 'bookmarks', 'isActive', 'isLocked',
      'lastSeen', 'createdAt', 'permissions', 'librariesAccessible', 'itemTagsSelected', 'hasOpenIDLink', 'refreshToken', 'accessToken'
    ])
    expect(body.user).toMatchObject({ username: 'user', type: 'user', refreshToken: null, isActive: true })
    expect(body.user.accessToken).toBeString()
    expect(body.user.permissions).not.toHaveProperty('librariesAccessible')
    expect(body.userDefaultLibraryId).toBeString()
    expect(body.serverSettings).not.toHaveProperty('tokenSecret')
    expect(body.serverSettings).not.toHaveProperty('authOpenIDClientSecret')
    expect(body.serverSettings.timeZone).toBeString()
    expect(body.Source).toBe('debian')

    const cookie = cookieOf(res, 'refresh_token')!
    expect(cookie).toMatch(/; Max-Age=2592000; Path=\/; Expires=[^;]+; HttpOnly; SameSite=Lax$/)
    expect(deps.sqlite.query('SELECT refreshToken FROM sessions WHERE refreshToken = ?').get(valueOf(cookie))).not.toBeNull()
    // the access token works on /api
    expect((await get(app, '/api/nope', { authorization: `Bearer ${body.user.accessToken}` })).status).toBe(404)
  })

  test('x-return-tokens: true puts the refresh token in the body and sets no cookie', async () => {
    const { app } = await makeApp()
    const res = await login(app, 'user', { 'x-return-tokens': 'true' })
    const body = (await res.json()) as any
    expect(body.user.refreshToken).toBeString()
    expect(cookieOf(res, 'refresh_token')).toBeUndefined()
  })

  test('secure cookie flag follows x-forwarded-proto', async () => {
    const { app } = await makeApp()
    const res = await login(app, 'user', { 'x-forwarded-proto': 'http, https' })
    expect(cookieOf(res, 'refresh_token')).toMatch(/; HttpOnly; Secure; SameSite=Lax$/)
  })

  test('login is case-insensitive on the username; the root user logs in with its password', async () => {
    const { app } = await makeApp()
    expect((await post(app, '/login', { username: 'ROOT', password: 'contract-root-pw' })).status).toBe(200)
  })

  test('wrong password, unknown user, inactive user: 401 "Unauthorized" as plain res.end (no content-type, no etag)', async () => {
    const { app, deps } = await makeApp()
    deps.sqlite.run("UPDATE users SET isActive = 0 WHERE username = 'guest'")
    for (const creds of [
      { username: 'user', password: 'wrong' },
      { username: 'nobody', password: 'x' },
      { username: 'guest', password: 'contract-guest-pw' },
      { username: 'user', password: 5 },
      { username: 'user', password: '' }
    ]) {
      const res = await post(app, '/login', creds)
      expect(res.status).toBe(401)
      expect(await res.text()).toBe('Unauthorized')
      expect(res.headers.get('content-type')).toBeNull()
      expect(res.headers.get('etag')).toBeNull()
      expect(res.headers.getSetCookie()).toEqual([])
    }
  })

  test('missing credentials: 400 "Bad Request"', async () => {
    const { app } = await makeApp()
    for (const body of [undefined, {}, { username: 'user' }, { password: 'x' }, { username: { a: 1 }, password: 'x' }]) {
      const res = await post(app, '/login', body)
      expect(res.status).toBe(400)
      expect(await res.text()).toBe('Bad Request')
    }
  })

  test('urlencoded form bodies work like JSON', async () => {
    const { app } = await makeApp()
    const res = await app.request(`${BASE}/login`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'username=user&password=contract-user-pw' })
    expect(res.status).toBe(200)
  })

  test('malformed JSON body: finalhandler 400 page', async () => {
    const { app } = await makeApp()
    const res = await app.request(`${BASE}/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"username":' })
    expect(res.status).toBe(400)
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8')
    expect(await res.text()).toContain('<pre>Bad Request</pre>')
  })

  test('passwordless root: empty password logs in, a non-empty one is denied; non-root without hash is denied', async () => {
    const { app, deps } = await makeApp()
    deps.sqlite.run("UPDATE users SET pash = '' WHERE username IN ('root', 'user')")
    expect((await post(app, '/login', { username: 'root', password: '' })).status).toBe(200)
    expect((await post(app, '/login', { username: 'root', password: 'x' })).status).toBe(401)
    expect((await post(app, '/login', { username: 'user', password: '' })).status).toBe(401)
  })

  test('eReader devices are listed by availability', async () => {
    const { app, deps } = await makeApp()
    const value = JSON.stringify({
      id: 'email-settings',
      ereaderDevices: [
        { name: 'admins', email: 'a@x', availabilityOption: 'adminOrUp' },
        { name: 'users', email: 'u@x', availabilityOption: 'userOrUp' },
        { name: 'guests', email: 'g@x', availabilityOption: 'guestOrUp' },
        { name: 'specific', email: 's@x', availabilityOption: 'specificUsers', users: [legacyTokens.userId] }
      ]
    })
    deps.sqlite.run("INSERT OR REPLACE INTO settings (key, value, createdAt, updatedAt) VALUES ('email-settings', ?, '2022-01-01 00:00:00.000 +00:00', '2022-01-01 00:00:00.000 +00:00')", [value])
    const names = async (u: 'root' | 'user') => ((await (await login(app, u)).json()) as any).ereaderDevices.map((d: any) => d.name)
    expect(await names('root')).toEqual(['admins', 'users', 'guests'])
    expect(await names('user')).toEqual(['users', 'guests', 'specific'])
  })
})

describe('POST /login with local auth disabled', () => {
  // Legacy registers the passport `local` strategy only when authActiveAuthMethods includes 'local'; without it
  // passport.authenticate('local') calls next(new Error('Unknown authentication strategy "local"')) and finalhandler
  // answers its production 500 page. Unit-only: the contract harness cannot patch a server's settings.
  test('answers the finalhandler 500 page, even with the right password, and still counts toward the rate limit', async () => {
    const { app, deps } = await makeApp()
    deps.settings.serverSettings.authActiveAuthMethods = ['openid']
    const res = await login(app, 'user')
    expect(res.status).toBe(500)
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8')
    expect(res.headers.get('content-security-policy')).toBe("default-src 'none'")
    expect(res.headers.get('etag')).toBeNull()
    expect(res.headers.getSetCookie()).toEqual([])
    expect(await res.text()).toContain('<pre>Internal Server Error</pre>')
    expect(res.headers.get('ratelimit-remaining')).toBe('39')
  })

  test('is read live: no session is created while off, and switching local back on makes login work again', async () => {
    const { app, deps } = await makeApp()
    const sessionCount = () => (deps.sqlite.query('SELECT count(*) AS n FROM sessions').get() as { n: number }).n
    const before = sessionCount()
    deps.settings.serverSettings.authActiveAuthMethods = ['openid']
    expect((await login(app, 'user')).status).toBe(500)
    expect(sessionCount()).toBe(before)
    deps.settings.serverSettings.authActiveAuthMethods = ['local', 'openid']
    expect((await login(app, 'user')).status).toBe(200)
  })
})

describe('login logging (legacy LocalAuthStrategy)', () => {
  const failed = (name: string, reason: string) => `[LocalAuth] Failed login attempt for username "${name}" from ip null (${reason})`

  test('each failure logs username, ip and reason, never the password', async () => {
    const { app, deps } = await makeApp()
    deps.sqlite.run("UPDATE users SET isActive = 0 WHERE username = 'guest'")
    deps.sqlite.run("UPDATE users SET pash = '' WHERE username = 'admin'")
    await post(app, '/login', { username: 'user', password: 'secret-wrong' })
    await post(app, '/login', { username: 'nobody', password: 'x' })
    await post(app, '/login', { username: 'guest', password: 'x' })
    await post(app, '/login', { username: 'admin', password: 'x' })
    await post(app, '/login', { username: 'user', password: 5 })
    deps.sqlite.run("UPDATE users SET pash = '' WHERE username = 'root'")
    await post(app, '/login', { username: 'root', password: 'x' })
    expect(logs.error.mock.calls.map((c) => c[1])).toEqual([
      failed('user', 'Invalid password'),
      failed('nobody', 'User not found'),
      failed('guest', 'User is not active'),
      failed('admin', 'User has no password set. Might have been created with OpenID'),
      failed('user', 'Invalid username or password'),
      failed('root', 'Root user has no password set')
    ])
    expect(JSON.stringify(logs.error.mock.calls)).not.toContain('secret-wrong')
  })

  test('a username cannot forge a second log line', async () => {
    const { app } = await makeApp()
    await post(app, '/login', { username: 'x"\n[LocalAuth] Failed login attempt for username "root"', password: 'y' })
    expect(logs.error.mock.calls).toHaveLength(1)
    expect(String(logs.error.mock.calls[0]![1])).not.toContain('\n')
  })

  test('success is logged as info', async () => {
    const { app } = await makeApp()
    await login(app, 'user')
    expect(logs.info).toHaveBeenCalledWith(logPrefix('INFO'), '[LocalAuth] User "user" logged in from ip null')
  })

  test('a rate-limit hit logs the legacy warning, with the path relative to the base path', async () => {
    const { app } = await makeApp({ env: { RATE_LIMIT_AUTH_MAX: '1' } })
    await post(app, '/login', { username: 'user', password: 'bad' })
    await post(app, '/login', { username: 'user', password: 'bad' }, { 'user-agent': 'curl/8' })
    expect(logs.warn).toHaveBeenCalledWith(logPrefix('WARN'), '[RateLimiter] Rate limit exceeded - Endpoint: POST /login, User-Agent: curl/8')
  })
})

describe('request body limits (legacy express.json 10mb / urlencoded 5mb)', () => {
  const send = (app: Awaited<ReturnType<typeof makeApp>>['app'], type: string, body: string) =>
    app.request(`${BASE}/login`, { method: 'POST', headers: { 'content-type': type }, body })

  test('JSON over 10 MiB is a 413 finalhandler page; a form over 5 MiB too', async () => {
    const { app } = await makeApp()
    for (const [type, body] of [
      ['application/json', JSON.stringify({ username: 'u', password: 'x'.repeat(10 * 1024 * 1024) })],
      ['application/x-www-form-urlencoded', `username=u&password=${'x'.repeat(5 * 1024 * 1024)}`]
    ] as const) {
      const res = await send(app, type, body)
      expect(res.status).toBe(413)
      expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8')
      expect(await res.text()).toContain('<pre>Payload Too Large</pre>')
    }
  })

  test('a JSON body between the form limit and the JSON limit is still parsed', async () => {
    const { app } = await makeApp()
    const res = await send(app, 'application/json', JSON.stringify({ username: 'user', password: 'x'.repeat(6 * 1024 * 1024) }))
    expect(res.status).toBe(401)
  })
})

describe('login rate limit (legacy authRateLimiter)', () => {
  test('defaults: 40 failed attempts per process-wide bucket, the 41st is 429 JSON; successes do not count', async () => {
    const { app } = await makeApp()
    for (let i = 0; i < 5; i++) expect((await login(app, 'user')).status).toBe(200)
    for (let i = 0; i < 40; i++) expect((await post(app, '/login', { username: 'user', password: 'bad' })).status).toBe(401)
    const res = await post(app, '/login', { username: 'user', password: 'bad' })
    expect(res.status).toBe(429)
    expect(res.headers.get('content-type')).toBe('application/json; charset=utf-8')
    expect(await res.json()).toEqual({ error: 'Too many authentication requests' })
    expect(res.headers.get('retry-after')).toMatch(/^\d+$/)
    expect(res.headers.get('ratelimit-policy')).toBe('40;w=600')
    expect(res.headers.get('ratelimit-limit')).toBe('40')
    expect(res.headers.get('ratelimit-remaining')).toBe('0')
    // a correct password is blocked too, regardless of client
    expect((await login(app, 'user', { 'x-forwarded-for': '198.51.100.9' })).status).toBe(429)
  })

  test('a 401 login carries the RateLimit-* headers too, counting down', async () => {
    const { app } = await makeApp()
    const first = await post(app, '/login', { username: 'user', password: 'bad' })
    expect(first.status).toBe(401)
    expect(first.headers.get('ratelimit-policy')).toBe('40;w=600')
    expect(first.headers.get('ratelimit-limit')).toBe('40')
    expect(first.headers.get('ratelimit-remaining')).toBe('39')
    expect(first.headers.get('ratelimit-reset')).toMatch(/^\d+$/)
    expect(first.headers.get('retry-after')).toBeNull()
    expect((await post(app, '/login', { username: 'user', password: 'bad' })).headers.get('ratelimit-remaining')).toBe('38')
  })

  test('RATE_LIMIT_AUTH_MAX / _WINDOW / _MESSAGE are honoured; 400 and 401 both count', async () => {
    const { app } = await makeApp({ env: { RATE_LIMIT_AUTH_MAX: '2', RATE_LIMIT_AUTH_WINDOW: '60000', RATE_LIMIT_AUTH_MESSAGE: 'slow down' } })
    expect((await post(app, '/login', { username: 'user', password: 'bad' })).status).toBe(401)
    expect((await post(app, '/login')).status).toBe(400)
    const res = await post(app, '/login', { username: 'user', password: 'bad' })
    expect(res.status).toBe(429)
    expect(await res.json()).toEqual({ error: 'slow down' })
    expect(res.headers.get('ratelimit-policy')).toBe('2;w=60')
  })

  test('RATE_LIMIT_AUTH_MAX=0 disables it', async () => {
    const { app } = await makeApp({ env: { RATE_LIMIT_AUTH_MAX: '0' } })
    for (let i = 0; i < 45; i++) await post(app, '/login', { username: 'user', password: 'bad' })
    expect((await login(app, 'user')).status).toBe(200)
  })
})

describe('POST /auth/refresh', () => {
  const refresh = (app: Parameters<typeof post>[0], headers: Record<string, string>) => post(app, '/auth/refresh', undefined, headers)

  test('via cookie: rotates, sets the new cookie, body has accessToken then refreshToken null', async () => {
    const { app } = await makeApp()
    const first = await login(app, 'user')
    const old = valueOf(cookieOf(first, 'refresh_token')!)
    const res = await refresh(app, { cookie: `refresh_token=${old}` })
    expect(res.status).toBe(200)
    const body = (await res.json()) as any
    expect(Object.keys(body.user).slice(-2)).toEqual(['accessToken', 'refreshToken'])
    expect(body.user.refreshToken).toBeNull()
    expect(body.user.accessToken).toBeString()
    const next = valueOf(cookieOf(res, 'refresh_token')!)
    expect(next).not.toBe(old)
  })

  test('via x-refresh-token header: refresh token also returned in the body', async () => {
    const { app } = await makeApp()
    const first = (await (await login(app, 'user', { 'x-return-tokens': 'true' })).json()) as any
    const res = await refresh(app, { 'x-refresh-token': first.user.refreshToken })
    expect(res.status).toBe(200)
    const body = (await res.json()) as any
    expect(body.user.refreshToken).toBeString()
    expect(body.user.refreshToken).not.toBe(first.user.refreshToken)
    // the header wins over a cookie
    const res2 = await refresh(app, { 'x-refresh-token': body.user.refreshToken, cookie: 'refresh_token=garbage' })
    expect(res2.status).toBe(200)
  })

  test('a rotated token retried within the grace period gets the current token back', async () => {
    const { app } = await makeApp()
    const old = ((await (await login(app, 'user', { 'x-return-tokens': 'true' })).json()) as any).user.refreshToken
    const a = (await (await refresh(app, { 'x-refresh-token': old })).json()) as any
    const b = (await (await refresh(app, { 'x-refresh-token': old })).json()) as any
    expect(b.user.refreshToken).toBe(a.user.refreshToken)
  })

  test('failures are 401 JSON with legacy messages', async () => {
    const { app, deps } = await makeApp()
    const none = await refresh(app, {})
    expect(none.status).toBe(401)
    expect(await none.json()).toEqual({ error: 'No refresh token provided' })
    const bad = await refresh(app, { 'x-refresh-token': 'garbage' })
    expect(bad.status).toBe(401)
    expect(await bad.json()).toEqual({ error: 'Invalid refresh token' })
    expect(await (await refresh(app, { 'x-refresh-token': legacyTokens.accessToken })).json()).toEqual({ error: 'Invalid token type' })
    // revoked: log in, then log out, then refresh with the old token
    const tok = ((await (await login(app, 'user', { 'x-return-tokens': 'true' })).json()) as any).user.refreshToken
    await post(app, '/logout', undefined, { 'x-refresh-token': tok })
    const revoked = await refresh(app, { 'x-refresh-token': tok })
    expect(revoked.status).toBe(401)
    expect(await revoked.json()).toEqual({ error: 'Invalid refresh token' })
    expect(deps.sqlite.query('SELECT count(*) AS n FROM sessions WHERE refreshToken = ?').get(tok)).toEqual({ n: 0 })
  })
})

describe('POST /logout', () => {
  test('destroys the session, clears refresh_token and auth_method cookies, answers { redirect_url: null }', async () => {
    const { app, deps } = await makeApp()
    const tok = valueOf(cookieOf(await login(app, 'user'), 'refresh_token')!)
    const res = await post(app, '/logout', undefined, { cookie: `refresh_token=${tok}` })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ redirect_url: null })
    expect(res.headers.get('etag')).toStartWith('W/"')
    expect(cookieOf(res, 'refresh_token')).toBe('refresh_token=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT')
    expect(cookieOf(res, 'auth_method')).toBe('auth_method=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT')
    expect(deps.sqlite.query('SELECT count(*) AS n FROM sessions WHERE refreshToken = ?').get(tok)).toEqual({ n: 0 })
  })

  test('without any token it still succeeds', async () => {
    const { app } = await makeApp()
    const res = await post(app, '/logout')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ redirect_url: null })
  })

  test('?allDevices=1 destroys every session of that user, leaving others', async () => {
    const { app, deps } = await makeApp()
    deps.sqlite.run('DELETE FROM sessions') // the fixture ships two sessions from its build
    const t1 = valueOf(cookieOf(await login(app, 'user'), 'refresh_token')!)
    await login(app, 'user')
    await login(app, 'admin')
    const before = deps.sqlite.query('SELECT count(*) AS n FROM sessions').get() as { n: number }
    await post(app, '/logout?allDevices=1', undefined, { cookie: `refresh_token=${t1}` })
    const after = deps.sqlite.query('SELECT count(*) AS n FROM sessions').get() as { n: number }
    expect(after.n).toBe(before.n - 2)
  })
})

describe('POST /init', () => {
  test('already initialised: 500 sendStatus body with an ETag', async () => {
    const { app } = await makeApp()
    const res = await post(app, '/init', { newRoot: { username: 'x', password: 'y' } })
    expect(res.status).toBe(500)
    expect(await res.text()).toBe('Internal Server Error')
    expect(res.headers.get('content-type')).toBe('text/plain; charset=utf-8')
    expect(res.headers.get('etag')).toStartWith('W/"')
  })

  test('fresh DB: creates the root user (200 OK with ETag), then refuses a second init', async () => {
    const { app, deps } = await makeApp({ fixture: false })
    expect(deps.sqlite.query("SELECT count(*) AS n FROM users").get()).toEqual({ n: 0 })
    const res = await post(app, '/init', { newRoot: { username: 'boss', password: 'pw' } })
    expect(res.status).toBe(200)
    expect(await res.text()).toBe('OK')
    expect(res.headers.get('etag')).toStartWith('W/"')
    const row = deps.sqlite.query('SELECT type, isActive, token, permissions, bookmarks, extraData FROM users WHERE username = ?').get('boss') as any
    expect(row.type).toBe('root')
    expect(row.isActive).toBe(1)
    expect(row.token).toBeString()
    expect(JSON.parse(row.extraData)).toEqual({ seriesHideFromContinueListening: [] })
    expect(JSON.parse(row.permissions)).toMatchObject({ download: true, update: true, delete: true, upload: true, createEreader: true, accessAllLibraries: true, accessAllTags: true, accessExplicitContent: true, selectedTagsNotAccessible: false, librariesAccessible: [], itemTagsSelected: [] })
    expect(await (await get(app, '/status')).json()).toMatchObject({ isInit: true })
    expect((await post(app, '/login', { username: 'boss', password: 'pw' })).status).toBe(200)
    expect((await post(app, '/init', { newRoot: { username: 'again' } })).status).toBe(500)
  })

  test('no username defaults to root; no password creates a passwordless root (and logs a warning)', async () => {
    const { app } = await makeApp({ fixture: false })
    expect((await post(app, '/init', { newRoot: {} })).status).toBe(200)
    expect(logs.warn).toHaveBeenCalledWith(logPrefix('WARN'), '[Server] Creating root user with no password')
    expect((await post(app, '/login', { username: 'root', password: '' })).status).toBe(200)
  })

  test('missing newRoot is a 400 (legacy would throw inside the handler and never answer)', async () => {
    const { app } = await makeApp({ fixture: false })
    expect((await post(app, '/init', {})).status).toBe(400)
    expect((await post(app, '/init')).status).toBe(400)
  })
})

describe('POST /auth/refresh racing a logout', () => {
  test('a session deleted while the refresh is in flight answers 401 "Invalid refresh token", like legacy', async () => {
    const { app, deps } = await makeApp()
    const cookie = cookieOf(await login(app, 'user'), 'refresh_token')!.split(';')[0]!
    const getById = deps.users.getById.bind(deps.users)
    deps.users.getById = async (id) => {
      deps.sqlite.run('DELETE FROM sessions')
      return getById(id)
    }
    const res = await post(app, '/auth/refresh', undefined, { cookie })
    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ error: 'Invalid refresh token' })
    expect(res.headers.getSetCookie()).toEqual([])
  })
})

describe('auth middleware on /api', () => {
  test('an invalid Bearer header wins over a valid ?token= (passport fromExtractors): 401', async () => {
    const { app } = await makeApp()
    expect((await get(app, `/api/nope?token=${legacyTokens.accessToken}`, { authorization: 'Bearer garbage' })).status).toBe(401)
    expect((await get(app, `/api/nope?token=${legacyTokens.accessToken}`, { authorization: `Bearer ${legacyTokens.accessToken}` })).status).toBe(404)
  })

  test('Bearer and ?token= authenticate the same user', async () => {
    const { app } = await makeApp()
    const bearer = await get(app, '/api/nope', { authorization: `Bearer ${legacyTokens.accessToken}` })
    const query = await get(app, `/api/nope?token=${legacyTokens.accessToken}`)
    expect(bearer.status).toBe(404)
    expect(query.status).toBe(404)
    expect(await query.text()).toBe(await bearer.text())
  })

  test('anonymous or bad credentials get 401 "Unauthorized" before any route matching, even for unknown paths', async () => {
    const { app } = await makeApp()
    for (const [path, headers] of [
      ['/api/nope', {}],
      ['/api/libraries', {}],
      ['/api/nope', { authorization: 'Bearer garbage' }],
      ['/api/nope', { authorization: 'Basic abc' }],
      ['/api/nope', { authorization: `Bearer ${legacyTokens.refreshToken}` }],
      ['/api/nope?token=garbage', {}]
    ] as const) {
      const res = await get(app, path, headers)
      expect(res.status).toBe(401)
      expect(await res.text()).toBe('Unauthorized')
      expect(res.headers.get('content-type')).toBeNull()
      expect(res.headers.get('etag')).toBeNull()
    }
  })

  test('authenticated unknown /api path is the Express 404 page', async () => {
    const { app } = await makeApp()
    const res = await get(app, '/api/nope', { authorization: `Bearer ${legacyTokens.accessToken}` })
    expect(res.status).toBe(404)
    expect(await res.text()).toContain('<pre>Cannot GET /audiobookshelf/api/nope</pre>')
  })

  test('works without the base path prefix too', async () => {
    const { app } = await makeApp()
    expect((await app.request('/api/nope')).status).toBe(401)
  })

  test('cover and author image GETs skip auth (legacy ignorePatterns); other methods and paths do not', async () => {
    const { app } = await makeApp()
    // past the auth guard; what the route answers is the items area's (A2: 400 from its UUID check)
    expect((await get(app, '/api/items/abc/cover')).status).not.toBe(401)
    expect((await get(app, '/api/authors/abc/image')).status).not.toBe(401)
    // R30: legacy tests `req.path`, which keeps a trailing slash, so these need a token
    expect((await get(app, '/api/items/abc/cover/')).status).toBe(401)
    expect((await get(app, '/api/authors/abc/image/')).status).toBe(401)
    expect((await app.request(`${BASE}/api/items/abc/cover`, { method: 'POST' })).status).toBe(401)
    expect((await get(app, '/api/items/abc/cover/extra')).status).toBe(401)
  })
})

describe('served from the root (ROUTER_BASE_PATH empty)', () => {
  test('auth routes and the /api guard work without a prefix', async () => {
    const { app } = await makeApp({ env: { ROUTER_BASE_PATH: '' } })
    const res = await app.request('/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'user', password: 'contract-user-pw' }) })
    expect(res.status).toBe(200)
    expect((await app.request('/api/nope')).status).toBe(401)
    expect((await app.request('/api/nope', { headers: { authorization: `Bearer ${legacyTokens.accessToken}` } })).status).toBe(404)
  })
})

describe('implicit OPTIONS on the new routes', () => {
  test('Allow is derived from the router', async () => {
    const { app } = await makeApp()
    for (const path of ['/login', '/logout', '/init', '/auth/refresh']) {
      const res = await app.request(`${BASE}${path}`, { method: 'OPTIONS' })
      expect(res.status).toBe(200)
      expect(res.headers.get('allow')).toBe('POST')
    }
  })
})
