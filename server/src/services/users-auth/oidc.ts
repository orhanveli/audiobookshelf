import { createHmac, timingSafeEqual } from 'node:crypto'
import * as client from 'openid-client'
import { and, eq, sql } from 'drizzle-orm'
import type { AppConfig } from '../../config'
import type { Db } from '../../db'
import type { UserPermissions } from '../../db/json-types'
import { users, type UserRow } from '../../db/schema'
import type { getRequestOrigin } from '../../http/host-prefix'
import type { Plan3Ports } from '../../ports'
import { logger } from '../../lib/logger'
import { userToOldJSONForBrowser } from '../../serializers/user'
import type { SettingsService } from '../settings'
import type { ClientInfo, TokenService } from '../tokens'
import { defaultPermissions, type UserService } from '../users'
import { PERMISSION_MAPPING } from './auth-settings'

/** S3 `getRequestOrigin`'s result. */
export type RequestOrigin = ReturnType<typeof getRequestOrigin>

/** A cookie an OIDC step sets; `value: null` clears it (Express `res.clearCookie(name)`). `maxAge` is in milliseconds, as Express takes it. */
export interface OidcCookie {
  name: string
  value: string | null
  maxAge?: number
  httpOnly?: boolean
  sameSite?: 'Lax' | 'Strict'
  secure?: boolean
  path?: string
}

/**
 * What an OIDC route answers: a 302 (Express `res.redirect`; `bare` is passport's own redirect: raw `Location`, empty body), or a
 * status with a text (`res.send(string)`) or JSON body.
 */
export type OidcStep = { redirect: string; bare?: true; cookies: OidcCookie[] } | { status: number; body: string | object; cookies: OidcCookie[] }

/** The signed cookie that replaces legacy's express-session for the OIDC authorization request; `http/oidc-cookies.ts` signs it. */
export const OIDC_SESSION_COOKIE = 'oidc_session'

/** `req.query` as Express builds it (`qsQuery`): a repeated or bracketed parameter is an array or object, which legacy's checks refuse. */
type Query = Record<string, unknown>
type UserInfo = Record<string, unknown> & { sub?: unknown }
type LoginResponse = { user: Record<string, unknown> }

/**
 * Legacy `OidcAuthStrategy.getClient()` throws when the settings are incomplete, and passport when the openid strategy is not
 * registered (OpenID not an active method); the route answers Express's 500 page for both.
 */
export class OidcNotConfiguredError extends Error {
  constructor(message = 'OpenID Connect settings are not valid') {
    super(message)
  }
}

/** The authorization request the callback needs, kept in the signed `oidc_session` cookie (legacy `req.session['oidc:<host>']`). */
interface AuthSession {
  key: string
  /** Legacy kept a client's `qs` array or object as is; such a state matches no callback. */
  state: unknown
  response_type: 'code'
  code_verifier?: string
  mobile?: unknown
  sso_redirect_uri?: string
}

const TEN_MINUTES = 10 * 60 * 1000
/** Legacy's LRU has a TTL but no size cap, and anyone may start a mobile login (porting/users-auth.md). */
const MAX_MOBILE_SESSIONS = 10_000
const TEN_YEARS = 1000 * 60 * 60 * 24 * 365 * 10
const API_BASED_AUTH_METHODS = ['api', 'openid-mobile']

/** Legacy `querystring.stringify`, which `url.format` uses: spaces as `%20`, the `encodeURIComponent` set. */
function legacyQuery(url: URL): string {
  url.search = [...url.searchParams].map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&')
  return url.toString()
}

/**
 * v5 `client_secret_basic` (`openid-client/lib/helpers/client.js:12,128`): `encodeURIComponent` with `%20` as `+`. v6 also escapes
 * `-_.!~*'()`, which providers that compare the header raw refuse for ids like `my-client`.
 */
function clientSecretBasicV5(secret: string): client.ClientAuth {
  const encode = (value: string) => encodeURIComponent(value).replace(/%20/g, '+')
  return (_as, metadata, _body, headers) => {
    headers.set('authorization', `Basic ${Buffer.from(`${encode(metadata.client_id)}:${encode(secret)}`).toString('base64')}`)
  }
}

/** HMAC algorithms v5 verified with the client secret (`secretForAlg`). */
const HMAC_HASH = new Map([
  ['HS256', 'sha256'],
  ['HS384', 'sha384'],
  ['HS512', 'sha512']
])

/** v5 `pickCb` (`openid-client/lib/client.js:44-59`): the only query keys its strategy counts as callback parameters. */
const V5_CALLBACK_PARAMS = new Set(['access_token', 'code', 'error_description', 'error_uri', 'error', 'expires_in', 'id_token', 'iss', 'response', 'session_state', 'state', 'token_type'])

/**
 * Ruling P2-R50: v6 checks asymmetric id_token signatures against `jwks_uri` (`enableNonRepudiationChecks`) but refuses HS*;
 * v5 checked those with the client secret. Done here for HS*, after v6 has checked that the header `alg` is the configured one.
 * `none` is refused (v5 accepted it when configured).
 */
function verifyIdTokenSignature(idToken: string | undefined, alg: string, secret: string): void {
  if (!idToken) throw new Error('No id_token in the token response')
  const [header, payload, signature] = idToken.split('.')
  const headerAlg = (JSON.parse(Buffer.from(header ?? '', 'base64url').toString()) as { alg?: unknown }).alg
  if (headerAlg === 'none' || alg === 'none') throw new Error('Unsigned id_token (alg none) refused')
  if (headerAlg !== alg) throw new Error(`unexpected JWT "alg" header parameter ${String(headerAlg)}`)
  const hash = HMAC_HASH.get(alg)
  if (!hash) return // asymmetric: v6 verified it through the JWKS
  const expected = createHmac(hash, secret).update(`${header}.${payload}`).digest()
  const given = Buffer.from(signature ?? '', 'base64url')
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw new Error('JWT signature verification failed')
}

const isHttpUrl = (url: unknown) => {
  try {
    return typeof url === 'string' && new URL(url).protocol === 'http:'
  } catch {
    return false
  }
}

const loginError = (message: string) => `/login?error=${encodeURIComponent(message)}&autoLaunch=0`

export interface OidcDeps {
  db: Db
  config: AppConfig
  settings: SettingsService
  users: UserService
  tokens: TokenService
  ports: Plan3Ports
  /** `userLoginResponse` bound to the app's deps (legacy `Auth.getUserLoginResponsePayload`). */
  loginResponse(user: UserRow): Promise<LoginResponse>
}

/** Legacy `OidcAuthStrategy` and the OIDC half of `Auth.js`, on openid-client v6. Takes plain inputs; `routes/oidc.ts` does the HTTP. */
export class OidcService {
  private configuration: client.Configuration | null = null
  /** Legacy `openIdAuthSession` (LRU, TTL 10 min): mobile redirect URIs by state, read once by `/auth/openid/mobile-redirect`. */
  private readonly mobileSessions = new Map<string, { mobile_redirect_uri: unknown; expires: number }>()

  constructor(private readonly deps: OidcDeps) {}

  /** Legacy `unuseAuthStrategy('openid')` / `useAuthStrategy`: drop the cached client so the next request reads the settings again. */
  reset(): void {
    this.configuration = null
  }

  private get s() {
    return this.deps.settings.serverSettings
  }

  /** Legacy `ServerSettings.isOpenIDAuthSettingsValid`. */
  private isConfigured(): boolean {
    const s = this.s
    return !!(s.authOpenIDIssuerURL && s.authOpenIDAuthorizationURL && s.authOpenIDTokenURL && s.authOpenIDUserInfoURL && s.authOpenIDJwksURL && s.authOpenIDClientID && s.authOpenIDClientSecret && s.authOpenIDTokenSigningAlgorithm)
  }

  /** Legacy `getClient()`: the client from the stored settings, no discovery. Throws `OidcNotConfiguredError` like legacy. */
  private client(): client.Configuration {
    if (this.configuration) return this.configuration
    if (!this.isConfigured()) throw new OidcNotConfiguredError()
    const s = this.s
    const server: client.ServerMetadata = {
      issuer: s.authOpenIDIssuerURL!,
      authorization_endpoint: s.authOpenIDAuthorizationURL!,
      token_endpoint: s.authOpenIDTokenURL!,
      userinfo_endpoint: s.authOpenIDUserInfoURL!,
      jwks_uri: s.authOpenIDJwksURL!,
      ...(s.authOpenIDLogoutURL ? { end_session_endpoint: s.authOpenIDLogoutURL } : {})
    }
    // v5 defaulted to client_secret_basic, v6 to client_secret_post: keep basic, with v5's encoding.
    const config = new client.Configuration(server, s.authOpenIDClientID!, { id_token_signed_response_alg: s.authOpenIDTokenSigningAlgorithm }, clientSecretBasicV5(s.authOpenIDClientSecret!))
    config.timeout = 10
    // v5 verified every id_token signature; v6 skips it unless asked, and refuses HS* when asked (verifyIdTokenSignature).
    if (!HMAC_HASH.has(s.authOpenIDTokenSigningAlgorithm!)) client.enableNonRepudiationChecks(config)
    // v5 allowed plain HTTP endpoints; keep providers on http working (porting/users-auth.md).
    if (Object.values(server).some(isHttpUrl)) client.allowInsecureRequests(config)
    this.configuration = config
    return config
  }

  /** Legacy `getStrategy()._key`: `oidc:<issuer hostname>`. */
  private sessionKey(): string {
    return `oidc:${new URL(this.s.authOpenIDIssuerURL!).hostname}`
  }

  /** Legacy `getScope()`. */
  private scope(): string {
    let scope = 'openid profile email'
    if (this.s.authOpenIDGroupClaim) scope += ' ' + this.s.authOpenIDGroupClaim
    if (this.s.authOpenIDAdvancedPermsClaim) scope += ' ' + this.s.authOpenIDAdvancedPermsClaim
    return scope
  }

  /** Legacy `isValidRedirectUri`: listed, or the list is `['*']`. */
  private isValidRedirectUri(uri: unknown): boolean {
    const list = this.s.authOpenIDMobileRedirectURIs
    return list.includes(uri as string) || (list.length === 1 && list[0] === '*')
  }

  /** Legacy `isValidWebCallbackUrl` (`OidcAuthStrategy.js:526-561`): same origin, inside the router base path, never protocol-relative. */
  isValidWebCallbackUrl(callbackUrl: unknown, origin: RequestOrigin): boolean {
    if (!callbackUrl) return false
    try {
      // Legacy calls `callbackUrl.startsWith`, which throws for an array or object.
      if (typeof callbackUrl !== 'string') throw new TypeError('callbackUrl.startsWith is not a function')
      if (callbackUrl.startsWith('//') || callbackUrl.startsWith('/\\')) {
        logger.warn(`[OidcAuth] Rejected protocol-relative callback URL: ${callbackUrl}`)
        return false
      }
      const resolved = callbackUrl.startsWith('/') ? new URL(callbackUrl, origin.origin) : new URL(callbackUrl)
      if (resolved.origin !== origin.origin) {
        logger.warn(`[OidcAuth] Rejected callback URL to different origin: ${callbackUrl} (expected ${origin.origin})`)
        return false
      }
      const pathname = decodeURIComponent(resolved.pathname)
      if (pathname.startsWith('//') || pathname.startsWith('/\\')) {
        logger.warn(`[OidcAuth] Rejected protocol-relative callback URL path: ${callbackUrl}`)
        return false
      }
      if (!resolved.pathname.startsWith(this.deps.config.routerBasePath + '/')) {
        logger.warn(`[OidcAuth] Rejected callback URL outside router base path: ${callbackUrl}`)
        return false
      }
      return true
    } catch {
      logger.error(`[OidcAuth] Invalid callback URL format: ${callbackUrl}`)
      return false
    }
  }

  /**
   * `GET /auth/openid`: legacy `getAuthorizationUrl` then `Auth.paramsToCookies`. Throws `OidcNotConfiguredError` before anything
   * else when the settings are incomplete, as legacy's `getClient()` does outside its try.
   */
  async startAuthorization(query: Query, origin: RequestOrigin): Promise<OidcStep> {
    const config = this.client()
    const key = this.sessionKey()
    let authorizationUrl: string
    let session: AuthSession
    const isMobileFlow = !!(query.response_type === 'code' || query.redirect_uri || query.code_challenge)
    try {
      const hostUrl = new URL(origin.origin)
      if (query.response_type && query.response_type !== 'code') return { status: 400, body: 'Invalid response_type, only code supported', cookies: [] }
      // A client's state stays as `qs` gave it (legacy): an array or object state is never a reachable session.
      const state: unknown = !isMobileFlow || !query.state ? client.randomState() : query.state
      const subfolder = this.s.authOpenIDSubfolderForRedirectURLs
      let redirectUri: string
      if (isMobileFlow) {
        if (!query.redirect_uri || !this.isValidRedirectUri(query.redirect_uri)) return { status: 400, body: 'Invalid redirect_uri', cookies: [] }
        // Legacy's LRU was keyed by the array object itself, which no later request can name.
        if (typeof state === 'string') this.setMobileSession(state, query.redirect_uri)
        redirectUri = new URL(`${subfolder}/auth/openid/mobile-redirect`, hostUrl).toString()
      } else {
        redirectUri = new URL(`${subfolder}/auth/openid/callback`, hostUrl).toString()
        if (query.state) return { status: 400, body: 'Invalid state, not allowed on web flow', cookies: [] }
      }

      // Legacy `generatePkce`.
      let codeChallenge: string
      let codeVerifier: string | undefined
      if (isMobileFlow) {
        if (!query.code_challenge) return { status: 400, body: 'code_challenge required for mobile flow (PKCE)', cookies: [] }
        if (query.code_challenge_method && query.code_challenge_method !== 'S256') return { status: 400, body: 'Only S256 code_challenge_method method supported', cookies: [] }
        codeChallenge = String(query.code_challenge) // v5 `authorizationParams` String()s it too (`client.js:97-98`); nothing stores it
      } else {
        codeVerifier = client.randomPKCECodeVerifier()
        codeChallenge = await client.calculatePKCECodeChallenge(codeVerifier)
      }

      session = { key, state, response_type: 'code', code_verifier: codeVerifier, mobile: query.redirect_uri, sso_redirect_uri: redirectUri }
      // v5 `client.authorizationUrl` parameter order, and its encoding.
      authorizationUrl = legacyQuery(
        client.buildAuthorizationUrl(config, {
          client_id: config.clientMetadata().client_id,
          scope: this.scope(),
          response_type: 'code',
          redirect_uri: redirectUri,
          state: String(state), // v5 `authorizationParams` String()s a non-string value (`client.js:97-98`)
          code_challenge: codeChallenge,
          code_challenge_method: String(query.code_challenge_method || 'S256')
        })
      )
    } catch (error) {
      logger.error(`[OidcAuth] Error generating authorization URL: ${error}`)
      return { status: 500, body: (error as Error)?.message || 'Unknown error', cookies: [] }
    }

    // Legacy `paramsToCookies(req, res, isMobileFlow ? 'openid-mobile' : 'openid')`.
    const cookies: OidcCookie[] = [{ name: OIDC_SESSION_COOKIE, value: JSON.stringify(session) }]
    if (!isMobileFlow) {
      if (query.state) cookies.push({ name: 'auth_state', value: String(query.state), maxAge: TEN_MINUTES, httpOnly: true })
      const callback = query.redirect_uri || query.callback
      if (!callback) return { status: 400, body: { message: 'No callback parameter' }, cookies }
      if (!this.isValidWebCallbackUrl(callback, origin)) {
        logger.warn(`[Auth] Rejected invalid callback URL: ${callback}`)
        return { status: 400, body: { message: 'Invalid callback URL - must be same-origin' }, cookies }
      }
      cookies.push({ name: 'auth_cb', value: callback as string, maxAge: TEN_MINUTES, httpOnly: true })
    }
    cookies.push({ name: 'auth_method', value: isMobileFlow ? 'openid-mobile' : 'openid', maxAge: TEN_YEARS, httpOnly: true })
    return { redirect: authorizationUrl, cookies }
  }

  private setMobileSession(state: string, uri: unknown): void {
    const now = Date.now()
    // Insertion order is expiry order (a reused state is re-inserted), so the sweep stops at the first live entry.
    for (const [k, v] of this.mobileSessions) {
      if (v.expires > now) break
      this.mobileSessions.delete(k)
    }
    this.mobileSessions.delete(state)
    if (this.mobileSessions.size >= MAX_MOBILE_SESSIONS) this.mobileSessions.delete(this.mobileSessions.keys().next().value!)
    this.mobileSessions.set(state, { mobile_redirect_uri: uri, expires: now + TEN_MINUTES })
  }

  /** `GET /auth/openid/mobile-redirect`: legacy `handleMobileRedirect`. */
  handleMobileRedirect(query: Query): OidcStep {
    const { state, code } = query
    const entry = typeof state === 'string' ? this.mobileSessions.get(state) : undefined
    if (!state || !entry || entry.expires <= Date.now()) {
      logger.error('[OidcAuth] /auth/openid/mobile-redirect route: State parameter mismatch')
      return { status: 400, body: 'State parameter mismatch', cookies: [] }
    }
    this.mobileSessions.delete(state as string)
    return { redirect: `${entry.mobile_redirect_uri}?code=${encodeURIComponent(String(code))}&state=${encodeURIComponent(state as string)}`, cookies: [] }
  }

  /**
   * `GET /auth/openid/callback`: legacy's session check, passport's openid-client strategy (state, PKCE, token grant, userinfo),
   * `verifyCallback`, then `handleLoginSuccessBasedOnCookie`. `cookies.oidc_session` is the verified session JSON.
   */
  async handleCallback(query: Query, cookies: Record<string, string>, origin: RequestOrigin, clientInfo: ClientInfo): Promise<OidcStep> {
    const config = this.client()
    let session: AuthSession | undefined
    try {
      const parsed = cookies[OIDC_SESSION_COOKIE] ? (JSON.parse(cookies[OIDC_SESSION_COOKIE]) as AuthSession) : undefined
      session = parsed?.key === this.sessionKey() ? parsed : undefined
    } catch {
      session = undefined
    }
    if (!session) {
      const isMobile = cookies.auth_method === 'openid-mobile' || !!query.code_verifier
      logger.error('[Auth] /auth/openid/callback route: No session')
      return isMobile ? { status: 400, body: 'No session', cookies: [] } : { redirect: loginError('No sign-in session'), cookies: [] }
    }
    // Passport errors with 'Unknown authentication strategy' while openid is not an active method: Express's 500 page.
    if (!this.s.authActiveAuthMethods.includes('openid')) throw new OidcNotConfiguredError('Unknown authentication strategy "openid-client"')
    // v5's passport strategy: a callback with no parameters (or only `iss`, a third-party initiated login) starts a new request.
    // shortcut: a bracketed key (`code[x]=1`) is a qs object here and dropped like v5's `code[x]`, but `code[]=1` counts as `code`; v5 drops it.
    const params = Object.keys(query).filter((k) => V5_CALLBACK_PARAMS.has(k) && (typeof query[k] === 'string' || Array.isArray(query[k])))
    if (params.length === 0 || (params.length === 1 && params[0] === 'iss')) return this.restartAuthorization(config, session)
    if (query.code_verifier) session.code_verifier = String(query.code_verifier)
    // Legacy quirk (porting/users-auth.md): `mobile` holds the redirect_uri string, never `true`, so errors always take the web path.
    const isMobile = (session.mobile as unknown) === true
    // Passport's strategy deletes the session state before it checks the response.
    const consumed: OidcCookie[] = [{ name: OIDC_SESSION_COOKIE, value: null }]
    const fail = (status: number, message: string, log: string): OidcStep => {
      logger.error(log)
      return isMobile ? { status, body: message, cookies: consumed } : { redirect: loginError(message), cookies: consumed }
    }

    let tokens: client.TokenEndpointResponse & client.TokenEndpointResponseHelpers
    let userinfo: UserInfo
    try {
      if (typeof session.state !== 'string') throw new Error(`state mismatch, expected ${session.state}, got: ${query.state}`)
      const current = new URL(session.sso_redirect_uri!)
      // A repeated parameter stays repeated, and the grant refuses it as v5 did.
      for (const [k, v] of Object.entries(query)) if (k !== 'code_verifier') for (const one of [v].flat()) current.searchParams.append(k, String(one))
      tokens = await client.authorizationCodeGrant(config, current, { pkceCodeVerifier: session.code_verifier, expectedState: session.state, idTokenExpected: true })
      verifyIdTokenSignature(tokens.id_token, this.s.authOpenIDTokenSigningAlgorithm!, this.s.authOpenIDClientSecret!)
      userinfo = (await client.fetchUserInfo(config, tokens.access_token, tokens.claims()!.sub)) as UserInfo
    } catch (error) {
      return fail(500, 'Error in callback', `[Auth] Error in openid callback - ${error}`)
    }

    const user = await this.verify(userinfo)
    if (!user) return fail(401, 'Unauthorized', '[Auth] No data in openid callback - Unauthorized')

    const out: OidcCookie[] = [...consumed, { name: 'openid_id_token', value: tokens.id_token ?? '', maxAge: TEN_YEARS, httpOnly: true, secure: true, sameSite: 'Strict' }]
    // Legacy `handleLoginSuccessBasedOnCookie`.
    const isApiBased = API_BASED_AUTH_METHODS.includes(cookies.auth_method ?? '')
    const { accessToken, refreshToken } = await this.deps.tokens.createSessionTokens(user, clientInfo)
    const response = await this.deps.loginResponse(user)
    response.user.refreshToken = isApiBased ? refreshToken : null
    response.user.accessToken = accessToken
    if (!isApiBased) out.push({ name: 'refresh_token', value: refreshToken })
    if (isApiBased) return { status: 200, body: response, cookies: out }
    if (cookies.auth_cb) {
      const stateQuery = cookies.auth_state ? `&state=${cookies.auth_state}` : ''
      return { redirect: `${cookies.auth_cb}?setToken=${response.user.token}&accessToken=${accessToken}${stateQuery}`, cookies: out }
    }
    logger.error('[Auth] No callback or already expired')
    return { redirect: loginError('No callback or already expired'), cookies: out }
  }

  /**
   * v5 `OpenIDConnectStrategy.authenticate` without callback parameters: a new state and PKCE pair replace the session, and
   * passport redirects (302, raw `Location`, empty body). The session keeps its redirect URI (porting/users-auth.md).
   */
  private async restartAuthorization(config: client.Configuration, session: AuthSession): Promise<OidcStep> {
    const state = client.randomState()
    const codeVerifier = client.randomPKCECodeVerifier()
    const next: AuthSession = { key: session.key, state, response_type: 'code', code_verifier: codeVerifier, sso_redirect_uri: session.sso_redirect_uri }
    const url = client.buildAuthorizationUrl(config, {
      client_id: config.clientMetadata().client_id,
      scope: this.scope(),
      response_type: 'code',
      ...(session.sso_redirect_uri ? { redirect_uri: session.sso_redirect_uri } : {}),
      state,
      code_challenge: await client.calculatePKCECodeChallenge(codeVerifier),
      code_challenge_method: 'S256'
    })
    return { redirect: legacyQuery(url), bare: true, cookies: [{ name: OIDC_SESSION_COOKIE, value: JSON.stringify(next) }] }
  }

  /** Legacy `verifyCallback`: the user to log in, or null (legacy's `done(null, null, 'Unauthorized')`). A user it created is removed on failure. */
  private async verify(userinfo: UserInfo): Promise<UserRow | null> {
    let created: UserRow | null = null
    try {
      if (!userinfo.sub) throw new Error('Invalid userinfo, no sub')
      const groupClaim = this.s.authOpenIDGroupClaim
      if (groupClaim && !userinfo[groupClaim]) throw new Error(`Group claim ${groupClaim} not found or empty in userinfo`)
      let user = await this.findOrCreateUserFromUserInfo(userinfo, (u) => (created = u))
      if (!user) throw new Error('User not active or not found') // legacy reads `user.isActive` of null: the same failure
      if (!user.isActive) throw new Error('User not active or not found')
      user = await this.setUserGroup(user, userinfo)
      user = await this.updateUserPermissions(user, userinfo)
      return user
    } catch (error) {
      logger.error(`[OidcAuth] openid callback error: ${(error as Error)?.message}`)
      if (created) this.deps.db.transaction((tx) => tx.delete(users).where(eq(users.id, created!.id)).run(), { behavior: 'immediate' })
      return null
    }
  }

  /**
   * Legacy `User.findUserFromOpenIdUserInfo` + `createUserFromOpenIdUserInfo` (`models/User.js:220-340`): by sub, then by email or
   * username per `authOpenIDMatchExistingBy` (linking the sub), then auto-register when enabled. Throws for legacy's `{ error }`.
   */
  async findOrCreateUserFromUserInfo(userinfo: UserInfo, onCreated: (user: UserRow) => void = () => {}): Promise<UserRow | null> {
    const sub = String(userinfo.sub)
    let user = await this.getUserByOpenIDSub(sub)
    if (user) return user

    const matchBy = this.s.authOpenIDMatchExistingBy
    if (matchBy === 'email') {
      if (!userinfo.email) throw new Error('No email in userinfo')
      // Only an explicit `email_verified: false` is refused.
      if (userinfo.email_verified === false) throw new Error('Email not verified')
      user = await this.getUserByEmail(String(userinfo.email))
      if (user?.extraData?.authOpenIDSub) throw new Error('User already linked to a different OpenID subject')
    } else if (matchBy === 'username') {
      const username = userinfo.preferred_username || userinfo.username
      if (!username) throw new Error('No username in userinfo')
      user = await this.deps.users.getByUsername(String(username))
      if (user?.extraData?.authOpenIDSub) throw new Error('User already linked to a different OpenID subject')
    }

    if (user) {
      if (!user.isActive) return user
      const extraData = { ...(user.extraData ?? {}), authOpenIDSub: sub }
      const updatedAt = new Date()
      this.deps.db.transaction((tx) => tx.update(users).set({ extraData, updatedAt }).where(eq(users.id, user!.id)).run(), { behavior: 'immediate' })
      return { ...user, extraData, updatedAt }
    }

    if (!this.s.authOpenIDAutoRegister) {
      logger.warn(`[User] openid: User not found and auto-register is disabled`)
      return null
    }
    logger.info(`[User] openid: Auto-registering user with sub "${sub}"`)
    const created = await this.createUser(userinfo, sub)
    onCreated(created)
    return created
  }

  private async getUserByOpenIDSub(sub: string): Promise<UserRow | null> {
    return (await this.deps.db.select().from(users).where(sql`json_extract(${users.extraData}, '$.authOpenIDSub') = ${sub}`).limit(1))[0] ?? null
  }

  private async getUserByEmail(email: string): Promise<UserRow | null> {
    return (await this.deps.db.select().from(users).where(and(sql`lower(${users.email}) = ${email.toLowerCase()}`)).limit(1))[0] ?? null
  }

  /** Legacy `createUserFromOpenIdUserInfo`: a `user` with default permissions, no password, the sub linked; emits `user_added`. */
  private async createUser(userinfo: UserInfo, sub: string): Promise<UserRow> {
    const id = crypto.randomUUID()
    const username = String(userinfo.preferred_username || userinfo.name || sub)
    const now = new Date()
    const user: UserRow = {
      id,
      username,
      email: userinfo.email && userinfo.email_verified ? String(userinfo.email) : null,
      pash: null,
      type: 'user',
      token: await this.deps.tokens.generateAccessToken({ id, username }),
      isActive: true,
      isLocked: false,
      lastSeen: null,
      permissions: defaultPermissions('user'),
      bookmarks: [],
      extraData: { authOpenIDSub: sub, seriesHideFromContinueListening: [] },
      createdAt: now,
      updatedAt: now
    }
    this.deps.db.transaction((tx) => tx.insert(users).values(user).run(), { behavior: 'immediate' })
    this.deps.ports.realtime.adminEmitter('user_added', userToOldJSONForBrowser(user, []))
    return user
  }

  /** Legacy `setUserGroup`: the highest of admin/user/guest in the group claim sets the type; root may only come in as admin. */
  private async setUserGroup(user: UserRow, userinfo: UserInfo): Promise<UserRow> {
    const claim = this.s.authOpenIDGroupClaim
    if (!claim) return user
    const groups = userinfo[claim]
    if (!groups) throw new Error(`Group claim ${claim} not found in userinfo`)
    const list = (groups as Array<{ toLowerCase(): string }>).map((group) => group.toLowerCase())
    const type = ['admin', 'user', 'guest'].find((role) => list.includes(role))
    if (!type) throw new Error(`No valid group found in userinfo: ${JSON.stringify(groups, null, 2)}`)
    if (user.type === 'root') {
      if (type !== 'admin') throw new Error(`Root user "${user.username}" cannot be downgraded to ${type}. Denying login.`)
      return user
    }
    if (user.type === type) return user
    logger.info(`[OidcAuth] openid callback: Updating user "${user.username}" type to "${type}" from "${user.type}"`)
    const updatedAt = new Date()
    this.deps.db.transaction((tx) => tx.update(users).set({ type, updatedAt }).where(eq(users.id, user.id)).run(), { behavior: 'immediate' })
    return { ...user, type, updatedAt }
  }

  /** Legacy `updateUserPermissions` + `User.updatePermissionsFromExternalJSON` (`models/User.js:982`). */
  private async updateUserPermissions(user: UserRow, userinfo: UserInfo): Promise<UserRow> {
    const claim = this.s.authOpenIDAdvancedPermsClaim
    if (!claim || user.type === 'admin' || user.type === 'root') return user
    const abs = userinfo[claim] as Record<string, any> | undefined
    if (!abs) throw new Error(`Advanced permissions claim ${claim} not found in userinfo`)

    const permissions: Record<string, any> = { ...(user.permissions ?? {}) }
    let hasUpdates = false
    for (const absKey of Object.keys(abs)) {
      const key = (PERMISSION_MAPPING as Record<string, string>)[absKey]
      if (!key) throw new Error(`Unexpected permission property: ${absKey}`)
      if (key !== 'librariesAccessible' && key !== 'itemTagsSelected' && permissions[key] !== !!abs[absKey]) {
        permissions[key] = !!abs[absKey]
        hasUpdates = true
      }
    }
    const librariesAccessible: string[] = permissions.librariesAccessible || []
    if (permissions.accessAllLibraries) {
      if (librariesAccessible.length) {
        permissions.librariesAccessible = []
        hasUpdates = true
      }
    } else if (abs.allowedLibraries?.length && abs.allowedLibraries.join(',') !== librariesAccessible.join(',')) {
      if (abs.allowedLibraries.some((id: unknown) => typeof id !== 'string')) throw new Error('Invalid permission property "allowedLibraries", expecting array of strings')
      permissions.librariesAccessible = abs.allowedLibraries
      hasUpdates = true
    }
    const itemTagsSelected: string[] = permissions.itemTagsSelected || []
    if (permissions.accessAllTags) {
      if (itemTagsSelected.length) {
        permissions.itemTagsSelected = []
        hasUpdates = true
      }
    } else if (abs.allowedTags?.length && abs.allowedTags.join(',') !== itemTagsSelected.join(',')) {
      if (abs.allowedTags.some((tag: unknown) => typeof tag !== 'string')) throw new Error('Invalid permission property "allowedTags", expecting array of strings')
      permissions.itemTagsSelected = abs.allowedTags
      hasUpdates = true
    }
    if (!hasUpdates) return user
    logger.info(`[OidcAuth] openid callback: Updating advanced perms for user "${user.username}" using "${JSON.stringify(abs)}"`)
    const updatedAt = new Date()
    const next = permissions as unknown as UserPermissions
    this.deps.db.transaction((tx) => tx.update(users).set({ permissions: next, updatedAt }).where(eq(users.id, user.id)).run(), { behavior: 'immediate' })
    return { ...user, permissions: next, updatedAt }
  }

  /** `GET /auth/openid/config`: legacy `getIssuerConfig`. The fetch is unguarded, as legacy's axios call (owner decision 1). */
  async getIssuerConfig(issuer: string): Promise<{ status: number; body: unknown }> {
    const issuerUrl = issuer.endsWith('/') ? issuer.slice(0, -1) : issuer
    let configUrl: URL | null = null
    try {
      configUrl = new URL(`${issuerUrl}/.well-known/openid-configuration`)
      if (!configUrl.pathname.endsWith('/.well-known/openid-configuration')) throw new Error('Invalid pathname')
    } catch (error) {
      // Legacy logs the URL when it parsed and only the pathname check failed, `null` when it did not parse.
      logger.error(`[OidcAuth] Failed to get openid configuration. Invalid URL "${configUrl}" ${error}`)
      return { status: 400, body: "Invalid request. Query param 'issuer' is invalid" }
    }
    try {
      // Legacy `OidcAuthStrategy.js:467` axios.get: non-2xx throws; a JSON body is parsed, anything else stays text.
      const res = await fetch(configUrl)
      if (!res.ok) throw new Error(`Request failed with status code ${res.status}`)
      const text = await res.text()
      let data: unknown = text
      try {
        data = JSON.parse(text)
      } catch {
        // axios keeps a body that is not JSON as a string
      }
      // A JSON `null` body: legacy reads `data.issuer` of null, which throws, so 400 below.
      if (data === null) throw new TypeError("Cannot read properties of null (reading 'issuer')")
      const read = (key: string) => (typeof data === 'object' ? (data as Record<string, unknown>)[key] : undefined)
      return {
        status: 200,
        body: {
          issuer: read('issuer'),
          authorization_endpoint: read('authorization_endpoint'),
          token_endpoint: read('token_endpoint'),
          userinfo_endpoint: read('userinfo_endpoint'),
          end_session_endpoint: read('end_session_endpoint'),
          jwks_uri: read('jwks_uri'),
          id_token_signing_alg_values_supported: read('id_token_signing_alg_values_supported')
        }
      }
    } catch (error) {
      logger.error(`[OidcAuth] Failed to get openid configuration at "${configUrl}" ${error}`)
      return { status: 400, body: 'Failed to get openid configuration' }
    }
  }

  /** `POST /logout`: legacy `getEndSessionUrl`. Null when OIDC is not configured or there is no end-session endpoint. */
  getEndSessionUrl(origin: RequestOrigin, idToken: string | undefined, authMethod: string | undefined): string | null {
    let config: client.Configuration
    try {
      config = this.client()
    } catch (error) {
      logger.error(`[OidcAuth] Cannot build end session URL - ${(error as Error).message}`)
      return null
    }
    if (!this.s.authOpenIDLogoutURL) return null
    const postLogoutRedirectUri = authMethod === 'openid' ? `${origin.origin}${this.deps.config.routerBasePath}/login` : undefined
    // v5 `endSessionUrl` parameter order: post_logout_redirect_uri, client_id, id_token_hint; absent values dropped.
    const params: Record<string, string> = {}
    if (postLogoutRedirectUri) params.post_logout_redirect_uri = postLogoutRedirectUri
    params.client_id = config.clientMetadata().client_id
    if (idToken) params.id_token_hint = idToken
    return legacyQuery(client.buildEndSessionUrl(config, params))
  }
}
