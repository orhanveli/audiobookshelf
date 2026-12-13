import { Hono, type Context } from 'hono'
import type { AppEnv } from '../app'
import type { AppDeps } from '../deps'
import { getClientIp } from '../auth/client-ip'
import { createAuthRateLimiter } from '../auth/rate-limit'
import { hashPassword, verifyPassword } from '../auth/password'
import { clearCookie, readCookie, REFRESH_COOKIE, setRefreshCookie } from '../http/cookies'
import { json } from '../http/json'
import { errorPage } from '../http/not-found'
import { logger } from '../lib/logger'
import { endStatus, sendStatus } from '../http/send-status'
import { userLoginResponse } from '../serializers/user'
import { getRequestOrigin } from '../http/host-prefix'

// passport-local `lookup`: absent, null and object values count as missing; scalars pass through for the type check.
const credential = (value: unknown): unknown => (value === undefined || value === null || typeof value === 'object' ? null : value)

export const clientOf = (c: Context<AppEnv>) => ({
  ip: getClientIp(c.req.raw.headers, c.env?.server?.requestIP(c.req.raw)?.address),
  userAgent: c.req.header('user-agent')
})

// Legacy `logFailedLoginAttempt` / success line, which operators feed to fail2ban or CrowdSec. Never the password.
// The username is client-controlled; the logger replaces control characters so it cannot forge a second log line.
const logFailedLogin = (name: string, ip: string | null, reason: string) =>
  name && logger.error(`[LocalAuth] Failed login attempt for username "${name}" from ip ${ip} (${reason})`)

/** Ported from legacy Auth.initAuthRoutes (local strategy, refresh, logout) and Server.js (`/init`). The OpenID routes are in `routes/oidc.ts`. */
export function authRoutes(deps: AppDeps): Hono<AppEnv> {
  const { config, tokens, users, settings } = deps
  const loginLimiter = createAuthRateLimiter(config.rateLimitAuth, config.routerBasePath)

  return new Hono<AppEnv>()
    .post('/login', loginLimiter, async (c) => {
      // Legacy only registers the passport `local` strategy when it is active; otherwise passport errors with
      // 'Unknown authentication strategy "local"' and finalhandler sends its 500 page. Read live so a settings change applies.
      if (!settings.serverSettings.authActiveAuthMethods.includes('local')) return errorPage(c, 500, 'Internal Server Error')
      const body = c.get('body')
      const username = credential(body.username)
      const password = credential(body.password)
      if (username === null || password === null) return endStatus(c, 400)
      const { ip } = clientOf(c)
      const fail = (name: string, reason: string) => (logFailedLogin(name, ip, reason), endStatus(c, 401))
      if (typeof username !== 'string' || typeof password !== 'string') return fail(typeof username === 'string' ? username : '[non-string]', 'Invalid username or password')

      const user = await users.getByUsername(username.toLowerCase())
      if (!user?.isActive) return fail(user ? user.username! : username, user ? 'User is not active' : 'User not found')
      // Only the root user may have no password, and then only an empty password logs in.
      if (!user.pash && user.type !== 'root') return fail(user.username!, 'User has no password set. Might have been created with OpenID')
      if (!(await verifyPassword(password, user.pash))) return fail(user.username!, !user.pash ? 'Root user has no password set' : 'Invalid password')
      logger.info(`[LocalAuth] User "${user.username}" logged in from ip ${ip}`)

      // Mobile apps ask for the refresh token in the body instead of a cookie.
      const returnTokens = c.req.header('x-return-tokens') === 'true'
      const { accessToken, refreshToken } = await tokens.createSessionTokens(user, clientOf(c))
      const response = await userLoginResponse(user, deps)
      response.user.refreshToken = returnTokens ? refreshToken : null
      response.user.accessToken = accessToken
      if (!returnTokens) setRefreshCookie(c, refreshToken, config.refreshTokenExpiry)
      return json(c, response)
    })

    .post('/auth/refresh', async (c) => {
      // The header (mobile apps) wins over the cookie and asks for the new refresh token in the body.
      const headerToken = c.req.header('x-refresh-token')
      const refreshToken = headerToken || readCookie(c, REFRESH_COOKIE)
      if (!refreshToken) return json(c, { error: 'No refresh token provided' }, 401)

      const result = await tokens.rotateRefreshToken(refreshToken)
      if ('error' in result) return json(c, { error: result.error }, 401)

      setRefreshCookie(c, result.refreshToken, config.refreshTokenExpiry)
      const response = await userLoginResponse(result.user, deps)
      response.user.accessToken = result.accessToken
      response.user.refreshToken = headerToken ? result.refreshToken : null
      return json(c, response)
    })

    .post('/logout', async (c) => {
      const refreshToken = readCookie(c, REFRESH_COOKIE) || c.req.header('x-refresh-token')
      clearCookie(c, REFRESH_COOKIE)
      if (refreshToken) {
        if (c.req.query('allDevices') === '1') await tokens.invalidateAllSessionsForRefreshToken(refreshToken)
        else await tokens.invalidateRefreshToken(refreshToken)
      }
      clearCookie(c, 'auth_method')
      const authMethod = readCookie(c, 'auth_method')
      let logoutUrl: string | null = null
      if (authMethod === 'openid' || authMethod === 'openid-mobile') {
        logoutUrl = deps.areas.usersAuth.oidc.getEndSessionUrl(getRequestOrigin(c), readCookie(c, 'openid_id_token'), authMethod)
        clearCookie(c, 'openid_id_token')
      }
      // The user agent goes on to the provider's logout URL, or stays when it is null.
      return json(c, { redirect_url: logoutUrl })
    })

    .post('/init', async (c) => {
      if (await settings.hasRootUser()) return sendStatus(c, 500)

      const newRoot = c.get('body').newRoot as Record<string, unknown> | null | undefined
      // Legacy dereferences newRoot unchecked, throws inside the async handler, and the unhandledRejection handler exits the process (Server.js:248-251); fail the request instead.
      if (!newRoot || typeof newRoot !== 'object') return sendStatus(c, 400)
      const { username, password } = newRoot
      if ((username !== undefined && typeof username !== 'string') || (password !== undefined && typeof password !== 'string')) return sendStatus(c, 400)

      const pash = password ? await hashPassword(password) : ''
      if (!pash) logger.warn('[Server] Creating root user with no password')
      const created = await users.createRoot({ username: username || 'root', pash, token: (id) => tokens.generateAccessToken({ id, username: username || 'root' }) })
      return sendStatus(c, created ? 200 : 500)
    })
}
