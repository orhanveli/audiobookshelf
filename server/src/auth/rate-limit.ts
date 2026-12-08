import type { Context, MiddlewareHandler } from 'hono'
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
 * With `key` (legacy `getPasswordChangeRateLimiter`, keyed by `req.user?.id`) each key gets its own bucket and window, as
 * express-rate-limit's memory store keeps one per key. `routerBasePath` is what legacy's `req.path` is relative to.
 */
export function createAuthRateLimiter({ windowMs, max, message }: AppConfig['rateLimitAuth'], routerBasePath = '', key?: (c: Context<AppEnv>) => string): MiddlewareHandler<AppEnv> {
  if (max === 0) return (_c, next) => next()
  const buckets = new Map<string, { hits: number; resetTime: number }>()
  return async (c, next) => {
    const now = Date.now()
    const name = key ? key(c) : ''
    let bucket = buckets.get(name)
    if (!bucket || bucket.resetTime <= now) {
      // One entry per key ever seen: the password limiter keys by user id, so the map is bounded by the user count.
      bucket = { hits: 0, resetTime: now + windowMs }
      buckets.set(name, bucket)
    }
    bucket.hits++
    const { hits, resetTime } = bucket
    const resetSeconds = Math.max(0, Math.ceil((resetTime - now) / 1000))
    c.header('ratelimit-policy', `${max};w=${Math.ceil(windowMs / 1000)}`)
    c.header('ratelimit-limit', String(max))
    c.header('ratelimit-remaining', String(Math.max(max - hits, 0)))
    if (resetSeconds) c.header('ratelimit-reset', String(resetSeconds))
    if (hits > max) {
      c.header('retry-after', String(resetSeconds))
      // Legacy's warning; `req.path` there is relative to the router base path.
      const userId = c.get('user')?.id
      logger.warn(`[RateLimiter] Rate limit exceeded - Endpoint: ${c.req.method} ${c.req.path.slice(routerBasePath.length)}${userId ? `, User: ${userId}` : ''}, User-Agent: ${c.req.header('user-agent') || 'Unknown'}`)
      return json(c, { error: message }, 429)
    }
    await next()
    // A new window may have replaced this bucket meanwhile; only the one this request counted in gives the hit back.
    if (c.res.status < 400 && bucket.hits > 0) bucket.hits--
  }
}
