import type { MiddlewareHandler } from 'hono'
import type { AppEnv } from '../app'

/**
 * Headers legacy sets on every response (Server.js). Applied after the handler so they also reach
 * 404s and the 304 built by the etag middleware. CSP depends on the stored `allowIframe` setting,
 * read per request because an admin can change it at runtime.
 */
export const parityHeaders: MiddlewareHandler<AppEnv> = async (c, next) => {
  await next()
  // Legacy sets this before the handlers run, so a handler (finalhandler's 404 page) can replace it: only fill the gap.
  if (!c.res.headers.has('content-security-policy') && !c.get('deps').settings.serverSettings.allowIframe) {
    c.res.headers.set('content-security-policy', "frame-ancestors 'self'")
  }
  c.res.headers.set('referrer-policy', 'no-referrer')
}
