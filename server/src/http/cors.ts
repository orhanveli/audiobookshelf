import type { MiddlewareHandler } from 'hono'
import type { AppEnv } from '../app'

// Not anchored, exactly as in legacy Server.js (so `/covers` and a prefixed path both match).
const COVER_OR_EBOOK = /\/api\/items\/([a-z0-9-]{36})\/(ebook|cover)(\/[0-9]+)?/
const BUILT_IN_ORIGINS = ['capacitor://localhost', 'http://localhost']

/**
 * Port of the CORS block in legacy Server.js `start()`. The mobile apps fetch ebooks and covers cross-origin, so those
 * paths (and every path when ALLOW_CORS=1, outside production, or when `allowedOrigins` is configured) get
 * `Access-Control-*` headers for the allowed origins, and OPTIONS from them is answered 200 before routing.
 * Legacy checks the path before the base path is added, and reads `allowedOrigins` from the live settings per request.
 * Headers are added after the handler so a handler can still set its own, like legacy where handlers run later.
 */
export const cors: MiddlewareHandler<AppEnv> = async (c, next) => {
  const { config, settings } = c.get('deps')
  const configured = settings.serverSettings.allowedOrigins
  // Express `req.path` is the raw pathname; Bun has already normalised `request.url` (dot segments, backslashes).
  // shortcut: `/api/items/<id>/./cover` matches here but not in legacy; same resource and allow-list, so grants nothing new.
  const path = new URL(c.req.url).pathname
  const origin = c.req.header('origin')

  let allowed = false
  if (config.allowCors || config.isDev || COVER_OR_EBOOK.test(path) || configured?.length) {
    allowed = config.allowCors || config.isDev || [...BUILT_IN_ORIGINS, ...(configured ?? [])].some((o) => o === origin)
  }

  if (!allowed) return next()

  const addHeaders = (res: Response) => {
    const set = (name: string, value: string) => {
      if (!res.headers.has(name)) res.headers.set(name, value)
    }
    // `String(undefined)`: Express `res.header(name, undefined)` sends the text "undefined" when there is no Origin.
    set('access-control-allow-origin', String(origin))
    set('access-control-allow-methods', 'GET, POST, PATCH, PUT, DELETE, OPTIONS')
    set('access-control-allow-headers', '*')
    set('access-control-allow-credentials', 'true')
  }

  if (c.req.method === 'OPTIONS') {
    // Express `res.sendStatus(200)`
    const res = c.body('OK', 200, { 'content-type': 'text/plain; charset=utf-8' })
    addHeaders(res)
    return res
  }
  await next()
  addHeaders(c.res)
}
