import type { MiddlewareHandler } from 'hono'
import type { AppEnv } from '../app'
import type { AppConfig } from '../config'
import { json } from '../http/json'
import { logger } from '../lib/logger'

/**
 * Legacy `authRateLimiter` (express-rate-limit 7, `skipSuccessfulRequests`, `standardHeaders: 'draft-6'`): one
 * process-wide fixed window, deliberately not keyed by client address (forwarding headers are spoofable). Every
 * request counts when it arrives and is given back if the response ends below 400, so only failed logins add up.
 * The window starts at the first counted request and resets on the first one after it ends.
 * `max: 0` disables it. In memory only: multiple server processes would each have their own bucket.
 */
export function createAuthRateLimiter({ windowMs, max, message }: AppConfig['rateLimitAuth'], routerBasePath = ''): MiddlewareHandler<AppEnv> {
  if (max === 0) return (_c, next) => next()
  let hits = 0
  let resetTime = 0
  return async (c, next) => {
    const now = Date.now()
    if (resetTime <= now) {
      hits = 0
      resetTime = now + windowMs
    }
    hits++
    const resetSeconds = Math.max(0, Math.ceil((resetTime - now) / 1000))
    c.header('ratelimit-policy', `${max};w=${Math.ceil(windowMs / 1000)}`)
    c.header('ratelimit-limit', String(max))
    c.header('ratelimit-remaining', String(Math.max(max - hits, 0)))
    if (resetSeconds) c.header('ratelimit-reset', String(resetSeconds))
    if (hits > max) {
      c.header('retry-after', String(resetSeconds))
      // Legacy's warning; `req.path` there is relative to the router base path.
      logger.warn(`[RateLimiter] Rate limit exceeded - Endpoint: ${c.req.method} ${c.req.path.slice(routerBasePath.length)}, User-Agent: ${c.req.header('user-agent') || 'Unknown'}`)
      return json(c, { error: message }, 429)
    }
    await next()
    if (c.res.status < 400 && hits > 0) hits--
  }
}
