import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { eq } from 'drizzle-orm'
import { users } from '../../src/db/schema'
import { BASE, login, makeApp, useTempDir } from '../auth/helpers'
import { recordingPorts, type PortCall } from '../helpers/recording-ports'
import { startStubServer, type StubServer } from '../../../contract/stubs'
import { STUB_CLIENT } from '../../../contract/stubs/users-auth'

useTempDir()

let stub: StubServer
beforeAll(async () => {
  stub = await startStubServer()
})
afterAll(() => stub.stop())

const ORIGIN = 'http://localhost'
type Jar = Record<string, string>

function keep(jar: Jar, res: Response): Response {
  for (const line of res.headers.getSetCookie()) {
    const [pair] = line.split(';')
    const [name, ...rest] = pair!.split('=')
    const value = decodeURIComponent(rest.join('='))
    if (value) jar[name!] = value
    else delete jar[name!]
  }
  return res
}
const cookieHeader = (jar: Jar) => Object.entries(jar).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('; ')

async function setup(settings: Record<string, unknown> = {}) {
  const recording = recordingPorts()
  const { app, deps } = await makeApp({ ports: recording.ports })
  const { user } = (await (await login(app, 'admin')).json()) as { user: { accessToken: string } }
  const issuer = `${stub.origin}/users-auth`
  const res = await app.request(`${BASE}/api/auth-settings`, {
    method: 'PATCH',
    headers: { authorization: `Bearer ${user.accessToken}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      authActiveAuthMethods: ['local', 'openid'],
      authOpenIDIssuerURL: issuer,
      authOpenIDAuthorizationURL: `${issuer}/authorize`,
      authOpenIDTokenURL: `${issuer}/token`,
      authOpenIDUserInfoURL: `${issuer}/userinfo`,
      authOpenIDJwksURL: `${issuer}/jwks`,
      authOpenIDLogoutURL: `${issuer}/logout`,
      authOpenIDClientID: STUB_CLIENT.id,
      authOpenIDClientSecret: STUB_CLIENT.secret,
      authOpenIDSubfolderForRedirectURLs: BASE,
      authOpenIDAutoRegister: true,
      ...settings
    })
  })
  expect(res.status).toBe(200)
  const get = (path: string, jar: Jar = {}) => app.request(`${ORIGIN}${BASE}${path}`, { headers: { cookie: cookieHeader(jar) } })
  const identity = (claims: Record<string, unknown>) => fetch(`${issuer}/identity`, { method: 'POST', body: JSON.stringify(claims) })
  const userAdded = () => recording.calls.filter((c: PortCall) => c.port === 'realtime' && c.method === 'adminEmitter' && c.args[0] === 'user_added')
  /** The users whose sockets were told to read them again, since the last call. */
  let seen = 0
  const changed = () => {
    const calls = recording.calls.slice(seen)
    seen = recording.calls.length
    return calls.filter((c: PortCall) => c.method === 'usersChanged').map((c: PortCall) => c.args[0])
  }

  /** Web login: /auth/openid, the provider's /authorize, then our callback. Returns the callback's response and the cookie jar. */
  async function webLogin(claims: Record<string, unknown> = {}) {
    const jar: Jar = {}
    await identity(claims)
    const start = keep(jar, await get('/auth/openid?callback=' + encodeURIComponent(`${BASE}/login`)))
    expect(start.status).toBe(302)
    const provider = await fetch(start.headers.get('location')!, { redirect: 'manual' })
    expect(provider.status).toBe(302)
    const back = new URL(provider.headers.get('location')!)
    const callback = keep(jar, await get(back.pathname.slice(BASE.length) + back.search, jar))
    return { callback, jar }
  }
  return { app, deps, get, identity, userAdded, changed, webLogin, issuer }
}

const errorOf = (res: Response) => new URL(res.headers.get('location')!, ORIGIN).searchParams.get('error')

describe('web login (legacy Auth.js /auth/openid + callback)', () => {
  test('redirect, provider, callback: 302 to auth_cb with the tokens, refresh_token and openid_id_token cookies', async () => {
    const { webLogin, deps } = await setup()
    const { callback, jar } = await webLogin()
    expect(callback.status).toBe(302)
    const location = new URL(callback.headers.get('location')!, ORIGIN)
    expect(location.pathname).toBe(`${BASE}/login`)
    expect(location.searchParams.get('setToken')).toBeTruthy()
    expect(location.searchParams.get('accessToken')).toBeTruthy()
    expect(jar.refresh_token).toBeTruthy()
    expect(jar.openid_id_token?.split('.')).toHaveLength(3)
    expect(jar.oidc_session).toBeUndefined() // consumed
    const created = (await deps.db.select().from(users).where(eq(users.username, 'oidcuser')))[0]!
    expect(created).toMatchObject({ type: 'user', email: 'oidc@example.com', pash: null })
    expect(created.extraData?.authOpenIDSub).toBe('stub-sub-1')
  })

  test('an id_token whose signature does not verify against jwks_uri is refused (v5 checked it)', async () => {
    const { webLogin, deps } = await setup()
    const { callback } = await webLogin({ _forgeSignature: true })
    expect(errorOf(callback)).toBe('Error in callback')
    expect(await deps.db.select().from(users).where(eq(users.username, 'oidcuser'))).toEqual([])
  })

  test('the authorization URL: v5 parameter order and encoding', async () => {
    const { get } = await setup()
    const res = await get('/auth/openid?callback=' + encodeURIComponent(`${BASE}/login`))
    const url = new URL(res.headers.get('location')!)
    expect([...url.searchParams.keys()]).toEqual(['client_id', 'scope', 'response_type', 'redirect_uri', 'state', 'code_challenge', 'code_challenge_method'])
    expect(url.search).toContain('scope=openid%20profile%20email')
    expect(url.searchParams.get('redirect_uri')).toBe(`${ORIGIN}${BASE}/auth/openid/callback`)
  })

  test('a callback without its session: web redirect, mobile 400', async () => {
    const { get } = await setup()
    const web = await get('/auth/openid/callback?code=x&state=y')
    expect(web.status).toBe(302)
    expect(errorOf(web)).toBe('No sign-in session')
    const mobile = await get('/auth/openid/callback?code=x&state=y&code_verifier=v')
    expect(mobile.status).toBe(400)
    expect(await mobile.text()).toBe('No session')
  })

  test('a forged oidc_session is no session', async () => {
    const { get } = await setup()
    const res = await get('/auth/openid/callback?code=x&state=y', { oidc_session: 'eyJleHAiOjk5OTk5OTk5OTk5OTksInN0YXRlIjoie30ifQ.forged' })
    expect(errorOf(res)).toBe('No sign-in session')
  })
})

describe('id_token signatures (ruling P2-R50)', () => {
  const loggedIn = (res: Response) => !!new URL(res.headers.get('location')!, ORIGIN).searchParams.get('accessToken')

  test('HS256: signed with the client secret logs in; a forged MAC or an RS256 token is refused', async () => {
    const { webLogin, deps } = await setup({ authOpenIDTokenSigningAlgorithm: 'HS256' })
    expect(errorOf((await webLogin({ _alg: 'HS256', _forgeSignature: true })).callback)).toBe('Error in callback')
    expect(await deps.db.select().from(users).where(eq(users.username, 'oidcuser'))).toEqual([])
    expect(errorOf((await webLogin({ _alg: 'RS256' })).callback)).toBe('Error in callback')
    expect(loggedIn((await webLogin({ _alg: 'HS256' })).callback)).toBe(true)
  })

  test('alg none is refused, configured or not', async () => {
    const none = await setup({ authOpenIDTokenSigningAlgorithm: 'none' })
    expect(errorOf((await none.webLogin({ _alg: 'none' })).callback)).toBe('Error in callback')
    const rs = await setup()
    expect(errorOf((await rs.webLogin({ _alg: 'none' })).callback)).toBe('Error in callback')
  })

  test('an algorithm setting named like a prototype key is not taken for HMAC', async () => {
    const { webLogin } = await setup({ authOpenIDTokenSigningAlgorithm: 'constructor' })
    expect(errorOf((await webLogin({ _alg: 'HS256' })).callback)).toBe('Error in callback')
  })

  test('algorithm confusion: an HS256 id_token while RS256 is configured is refused', async () => {
    const { webLogin, deps } = await setup()
    expect(errorOf((await webLogin({ _alg: 'HS256' })).callback)).toBe('Error in callback')
    expect(await deps.db.select().from(users).where(eq(users.username, 'oidcuser'))).toEqual([])
  })
})

describe('callback without parameters (v5 passport strategy restart)', () => {
  // Only v5's callback parameters count (`pickCb`): a third-party initiated login (OIDC Core §4) or unrelated keys still restart.
  test.each([[''], ['?iss=https%3A%2F%2Fidp.example'], ['?iss=https%3A%2F%2Fidp.example&login_hint=u&target_link_uri=x'], ['?foo=1'], ['?code_verifier=v']])('%p with a session starts a new authorization request, which completes', async (search) => {
    const { get } = await setup()
    const jar: Jar = {}
    const start = keep(jar, await get('/auth/openid?callback=' + encodeURIComponent(`${BASE}/login`)))
    const first = new URL(start.headers.get('location')!)
    const restart = keep(jar, await get(`/auth/openid/callback${search}`, jar))
    expect(restart.status).toBe(302)
    expect(restart.headers.get('content-length')).toBe('0')
    expect(restart.headers.get('vary')).toBeNull()
    expect(await restart.text()).toBe('')
    const second = new URL(restart.headers.get('location')!)
    expect([...second.searchParams.keys()]).toEqual(['client_id', 'scope', 'response_type', 'redirect_uri', 'state', 'code_challenge', 'code_challenge_method'])
    expect(second.searchParams.get('redirect_uri')).toBe(first.searchParams.get('redirect_uri'))
    expect(second.searchParams.get('state')).not.toBe(first.searchParams.get('state'))
    const provider = await fetch(second, { redirect: 'manual' })
    const back = new URL(provider.headers.get('location')!)
    const done = await get(back.pathname.slice(BASE.length) + back.search, jar)
    expect(new URL(done.headers.get('location')!, ORIGIN).searchParams.get('accessToken')).toBeTruthy()
  })
})

describe('mobile login', () => {
  const challenge = (verifier: string) => new Bun.CryptoHasher('sha256').update(verifier).digest('base64url')

  test('client state and S256 challenge; mobile-redirect sends the code to the app once; the app redeems it with its verifier', async () => {
    const { get } = await setup()
    const jar: Jar = {}
    const verifier = 'mobile-verifier-0123456789-0123456789-0123456789'
    const start = keep(jar, await get(`/auth/openid?response_type=code&redirect_uri=${encodeURIComponent('audiobookshelf://oauth')}&state=client-state&code_challenge=${challenge(verifier)}&code_challenge_method=S256`))
    expect(start.status).toBe(302)
    expect(jar.auth_method).toBe('openid-mobile')
    expect(jar.auth_cb).toBeUndefined()
    const provider = await fetch(start.headers.get('location')!, { redirect: 'manual' })
    const back = new URL(provider.headers.get('location')!)
    expect(back.pathname).toBe(`${BASE}/auth/openid/mobile-redirect`)

    const redirect = await get(back.pathname.slice(BASE.length) + back.search)
    expect(redirect.status).toBe(302)
    const app = new URL(redirect.headers.get('location')!)
    expect(app.protocol).toBe('audiobookshelf:')
    expect(app.searchParams.get('state')).toBe('client-state')
    const again = await get(back.pathname.slice(BASE.length) + back.search)
    expect(again.status).toBe(400)
    expect(await again.text()).toBe('State parameter mismatch')

    const done = await get(`/auth/openid/callback?code=${app.searchParams.get('code')}&state=client-state&code_verifier=${verifier}`, jar)
    expect(done.status).toBe(200)
    const body = (await done.json()) as { user: { refreshToken: string | null; accessToken: string } }
    expect(body.user.refreshToken).toBeTruthy()
    expect(body.user.accessToken).toBeTruthy()
  })

  test('a repeated state is written as v5 writes it (a,b) but never becomes a session', async () => {
    const { get } = await setup()
    const jar: Jar = {}
    const start = keep(jar, await get(`/auth/openid?response_type=code&redirect_uri=${encodeURIComponent('audiobookshelf://oauth')}&state=a&state=b&code_challenge=abc&code_challenge_method=S256`))
    expect(start.status).toBe(302)
    expect(new URL(start.headers.get('location')!).search).toContain('&state=a%2Cb&')
    const redirect = await get('/auth/openid/mobile-redirect?code=c&state=a%2Cb')
    expect([redirect.status, await redirect.text()]).toEqual([400, 'State parameter mismatch'])
    const callback = await get('/auth/openid/callback?code=c&state=a%2Cb', jar)
    expect(errorOf(callback)).toBe('Error in callback')
  })

  test('the redirect body follows Express content negotiation and escape-html', async () => {
    const { app, get } = await setup()
    await get(`/auth/openid?response_type=code&redirect_uri=${encodeURIComponent('audiobookshelf://oauth')}&state=s1&code_challenge=abc`)
    const res = await app.request(`${ORIGIN}${BASE}/auth/openid/mobile-redirect?code=a'b&state=s1`, { headers: { accept: 'text/html, text/plain' } })
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8')
    expect(await res.text()).toBe(`<p>Found. Redirecting to <a href="audiobookshelf://oauth?code=a&#39;b&amp;state=s1">audiobookshelf://oauth?code=a&#39;b&amp;state=s1</a></p>`)
  })

  test('a private-use redirect URI (RFC 8252, upstream #5717) works when it is on the list, and only written exactly so', async () => {
    const { get } = await setup({ authOpenIDMobileRedirectURIs: ['com.example.app:/callback'] })
    const start = (uri: string) => get(`/auth/openid?response_type=code&redirect_uri=${encodeURIComponent(uri)}&state=s1&code_challenge=abc`)
    expect((await start('com.example.app:/callback')).status).toBe(302)
    expect((await get('/auth/openid/mobile-redirect?code=c&state=s1')).headers.get('location')).toBe('com.example.app:/callback?code=c&state=s1')
    for (const uri of ['com.example.app:/callback/', 'com.example.app:/callback/x', 'com.example.app:/', 'COM.example.app:/callback', 'com.example.app://callback', 'javascript:/callback', 'audiobookshelf://oauth']) {
      const res = await start(uri)
      expect([uri, res.status, await res.text()]).toEqual([uri, 400, 'Invalid redirect_uri'])
    }
  })

  test('plain challenge method 400; unknown redirect URI 400; response_type=token 400; web state 400', async () => {
    const { get } = await setup()
    const plain = await get(`/auth/openid?redirect_uri=${encodeURIComponent('audiobookshelf://oauth')}&code_challenge=x&code_challenge_method=plain`)
    expect([plain.status, await plain.text()]).toEqual([400, 'Only S256 code_challenge_method method supported'])
    const unknown = await get(`/auth/openid?redirect_uri=${encodeURIComponent('evil://x')}&code_challenge=x`)
    expect([unknown.status, await unknown.text()]).toEqual([400, 'Invalid redirect_uri'])
    const token = await get('/auth/openid?response_type=token')
    expect([token.status, await token.text()]).toEqual([400, 'Invalid response_type, only code supported'])
    const state = await get(`/auth/openid?state=x&callback=${encodeURIComponent(`${BASE}/login`)}`)
    expect([state.status, await state.text()]).toEqual([400, 'Invalid state, not allowed on web flow'])
  })
})

describe('users from userinfo (legacy User.findUserFromOpenIdUserInfo / createUserFromOpenIdUserInfo)', () => {
  test('auto-register off: no user, Unauthorized; on: created and user_added emitted', async () => {
    const off = await setup({ authOpenIDAutoRegister: false })
    expect(errorOf((await off.webLogin()).callback)).toBe('Unauthorized')
    expect(await off.deps.db.select().from(users).where(eq(users.username, 'oidcuser'))).toEqual([])
    const on = await setup()
    await on.webLogin()
    expect(on.userAdded()).toHaveLength(1)
  })

  test('match by email links the sub; an unverified email is denied; an account linked to another sub is denied', async () => {
    const { deps, webLogin } = await setup({ authOpenIDMatchExistingBy: 'email', authOpenIDAutoRegister: false })
    deps.db.update(users).set({ email: 'User@Example.com' }).where(eq(users.username, 'user')).run()
    expect(errorOf((await webLogin({ email: 'user@example.com', email_verified: false })).callback)).toBe('Unauthorized')
    const ok = (await webLogin({ email: 'user@example.com' })).callback
    expect(new URL(ok.headers.get('location')!, ORIGIN).searchParams.get('accessToken')).toBeTruthy()
    expect((await deps.db.select().from(users).where(eq(users.username, 'user')))[0]!.extraData?.authOpenIDSub).toBe('stub-sub-1')
    expect(errorOf((await webLogin({ sub: 'other-sub', email: 'user@example.com' })).callback)).toBe('Unauthorized')
  })

  test('match by username', async () => {
    const { deps, webLogin } = await setup({ authOpenIDMatchExistingBy: 'username', authOpenIDAutoRegister: false })
    const { callback } = await webLogin({ preferred_username: 'restricted' })
    expect(callback.status).toBe(302)
    expect(errorOf(callback)).toBeNull()
    expect((await deps.db.select().from(users).where(eq(users.username, 'restricted')))[0]!.extraData?.authOpenIDSub).toBe('stub-sub-1')
  })

  test('group claim: Admin makes an admin, no known group is Unauthorized and removes the user it created, root is never demoted', async () => {
    const { deps, webLogin } = await setup({ authOpenIDGroupClaim: 'groups' })
    await webLogin({ groups: ['Admin', 'user'] })
    expect((await deps.db.select().from(users).where(eq(users.username, 'oidcuser')))[0]!.type).toBe('admin')
    expect(errorOf((await webLogin({ sub: 'sub-2', preferred_username: 'nobody', groups: ['other'] })).callback)).toBe('Unauthorized')
    expect(await deps.db.select().from(users).where(eq(users.username, 'nobody'))).toEqual([])

    const root = await setup({ authOpenIDGroupClaim: 'groups', authOpenIDMatchExistingBy: 'username' })
    expect(errorOf((await root.webLogin({ sub: 'root-sub', preferred_username: 'root', groups: ['user'] })).callback)).toBe('Unauthorized')
    expect((await root.deps.db.select().from(users).where(eq(users.username, 'root')))[0]!.type).toBe('root')
  })

  test('advanced permissions claim is applied to a user', async () => {
    const { deps, webLogin } = await setup({ authOpenIDAdvancedPermsClaim: 'abs' })
    await webLogin({ abs: { canDownload: false, canUpload: true, canAccessAllLibraries: false, allowedLibraries: ['lib-1'] } })
    const perms = (await deps.db.select().from(users).where(eq(users.username, 'oidcuser')))[0]!.permissions as Record<string, unknown>
    expect(perms).toMatchObject({ download: false, upload: true, accessAllLibraries: false, librariesAccessible: ['lib-1'] })
  })

  test('a login that changes the type or the permissions tells the open sockets of the user, one that changes nothing does not', async () => {
    const s = await setup({ authOpenIDGroupClaim: 'groups', authOpenIDAdvancedPermsClaim: 'abs' })
    const claims = (groups: string[], canDownload: boolean) => s.webLogin({ groups, abs: { canDownload } })
    await claims(['user'], true)
    const { id } = (await s.deps.db.select().from(users).where(eq(users.username, 'oidcuser')))[0]!
    s.changed()
    await claims(['user'], true)
    expect(s.changed()).toEqual([])
    await claims(['user'], false)
    expect(s.changed()).toEqual([id])
    await claims(['admin'], false)
    expect(s.changed()).toEqual([id])
  })
})

describe('logout and issuer config', () => {
  test('POST /logout with auth_method=openid answers the provider end-session URL (v5 order)', async () => {
    const { app } = await setup()
    const res = await app.request(`${ORIGIN}${BASE}/logout`, { method: 'POST', headers: { cookie: 'auth_method=openid; openid_id_token=the-id-token' } })
    const { redirect_url } = (await res.json()) as { redirect_url: string }
    const url = new URL(redirect_url)
    expect(url.origin + url.pathname).toBe(`${stub.origin}/users-auth/logout`)
    expect([...url.searchParams]).toEqual([
      ['post_logout_redirect_uri', `${ORIGIN}${BASE}/login`],
      ['client_id', STUB_CLIENT.id],
      ['id_token_hint', 'the-id-token']
    ])
  })

  test('/auth/openid/config reads the provider document', async () => {
    const { app } = await setup()
    const { user } = (await (await login(app, 'admin')).json()) as { user: { accessToken: string } }
    const res = await app.request(`${BASE}/auth/openid/config?issuer=${encodeURIComponent(`${stub.origin}/users-auth/`)}`, { headers: { authorization: `Bearer ${user.accessToken}` } })
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ issuer: `${stub.origin}/users-auth`, jwks_uri: `${stub.origin}/users-auth/jwks` })
  })
})
