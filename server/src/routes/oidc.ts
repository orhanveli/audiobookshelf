import { Hono, type Context } from 'hono'
import type { AppEnv } from '../app'
import type { AppDeps } from '../deps'
import { authMiddleware } from '../auth/middleware'
import { getRequestOrigin } from '../http/host-prefix'
import { errorPage } from '../http/not-found'
import { readOidcCookies, writeOidcStep, type OidcStep } from '../http/oidc-cookies'
import { json } from '../http/json'
import { qsQuery } from '../http/query'
import { sendStatus } from '../http/send-status'
import { logger } from '../lib/logger'
import { OidcNotConfiguredError } from '../services/users-auth/oidc'
import { clientOf } from './auth'

/**
 * A3 `/auth/openid...`, mounted at `<base>`: its routes carry the `/auth/openid` prefix. Pre-mounted in `app.ts` (S4); the area adds its routes here.
 * Attach middleware per route only, never `router.use` (it would run for every later route and every unknown path).
 * Legacy `Auth.initAuthRoutes` (`Auth.js:363-484`); the work is `OidcService`'s.
 */
export function oidcRoutes(deps: AppDeps): Hono<AppEnv> {
  const oidc = () => deps.areas.usersAuth.oidc
  const secret = () => deps.settings.serverSettings.tokenSecret ?? ''
  const write = (c: Context<AppEnv>, step: OidcStep) => writeOidcStep(c, step, secret(), deps.config.refreshTokenExpiry)
  // Legacy `getClient()` throws on incomplete settings, and passport on an unregistered strategy: Express's 500 page.
  const run = async (c: Context<AppEnv>, step: () => Promise<OidcStep> | OidcStep) => {
    try {
      return write(c, await step())
    } catch (error) {
      if (!(error instanceof OidcNotConfiguredError)) throw error
      logger.error(`[Auth] ${error.message}`)
      return errorPage(c, 500, 'Internal Server Error')
    }
  }

  return new Hono<AppEnv>()
    .get('/auth/openid', (c) => run(c, () => oidc().startAuthorization(qsQuery(c), getRequestOrigin(c))))
    .get('/auth/openid/mobile-redirect', (c) => write(c, oidc().handleMobileRedirect(qsQuery(c))))
    .get('/auth/openid/callback', (c) => run(c, () => oidc().handleCallback(qsQuery(c), readOidcCookies(c, secret()), getRequestOrigin(c), clientOf(c))))
    .get('/auth/openid/config', authMiddleware, async (c) => {
      const user = c.get('user')!
      if (user.type !== 'admin' && user.type !== 'root') {
        logger.error(`[Auth] Non-admin user "${user.username}" attempted to get issuer config`)
        return sendStatus(c, 403)
      }
      const issuer = c.req.queries('issuer')
      if (!issuer || issuer.length !== 1 || !issuer[0]) return c.body("Invalid request. Query param 'issuer' is required", 400, { 'content-type': 'text/html; charset=utf-8' })
      const result = await oidc().getIssuerConfig(issuer[0])
      if (result.status !== 200) return c.body(result.body as string, result.status as 400, { 'content-type': 'text/html; charset=utf-8' })
      return json(c, result.body)
    })
}
