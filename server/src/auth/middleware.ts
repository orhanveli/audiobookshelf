import type { MiddlewareHandler } from 'hono'
import type { AppEnv } from '../app'
import { endStatus } from '../http/send-status'

// Legacy Auth.ignorePatterns, relative to the /api mount: public cover and author image GETs.
const NO_AUTH = [/^\/items\/[^/]+\/cover$/, /^\/authors\/[^/]+\/image$/]

// passport-jwt `fromAuthHeaderAsBearerToken`: "<scheme> <value>" with scheme `bearer` in any case.
function bearerToken(header: string | undefined): string | undefined {
  const match = header?.match(/(\S+)\s+(\S+)/)
  return match && match[1]!.toLowerCase() === 'bearer' ? match[2] : undefined
}

/**
 * Mounted on `<base>/api/*`. Like passport's jwt strategy: token from the Bearer header, else `?token=` (the
 * audio/cover URLs clients build), the same verification for both; anything else is a bare 401 `Unauthorized`.
 * Runs before route matching, so unknown /api paths answer 401 to anonymous requests and 404 only to signed-in ones.
 */
export const authMiddleware: MiddlewareHandler<AppEnv> = async (c, next) => {
  const deps = c.get('deps')
  // `req.path` as legacy tests it: un-decoded and keeping a trailing slash, so `/cover/` needs a token (R30). `c.req.path` loses the slash.
  const base = deps.config.routerBasePath
  const raw = new URL(c.req.url).pathname
  const relative = (raw.startsWith(base) ? raw : `${base}${raw}`).slice(`${base}/api`.length)
  if (c.req.method === 'GET' && NO_AUTH.some((pattern) => pattern.test(relative))) return next()

  const token = bearerToken(c.req.header('authorization')) ?? c.req.query('token')
  const user = token ? await deps.tokens.verifyAccessToken(token) : null
  if (!user) return endStatus(c, 401)
  c.set('user', user)
  await next()
}
