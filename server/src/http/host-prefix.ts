import type { Context } from 'hono'
import type { AppEnv } from '../app'
import type { RequestOrigin } from '../lib/http-types'

export type { RequestOrigin }

/** Legacy `isRequestSecure`: a TLS connection, or `X-Forwarded-Proto` is (or lists, as Nginx Proxy Manager sends `http, https`) `https`. */
export function isRequestSecure(c: Context): boolean {
  if (new URL(c.req.url).protocol === 'https:') return true
  const forwarded = (c.req.header('x-forwarded-proto') ?? '').toLowerCase()
  return forwarded === 'https' || forwarded.split(',').map((part) => part.trim()).includes('https')
}

/** Legacy `utils/requestUtils.js` `getRequestOrigin`: protocol from the connection / `X-Forwarded-Proto`, host from the `Host` header as sent. */
export function getRequestOrigin(c: Context<AppEnv>): RequestOrigin {
  const protocol = isRequestSecure(c) ? 'https' : 'http'
  // The URL's host is Bun's reading of the Host header; it only differs for a request that sent none.
  const host = c.req.header('host') ?? new URL(c.req.url).host
  return { protocol, host, origin: `${protocol}://${host}` }
}

/**
 * Legacy `req.originalHostPrefix` (Server.js:325-330): the request origin plus the base path, but only when the URL
 * the client sent carried it (a reverse proxy that strips the base path sends requests without it).
 * `startsWith` on path + query, as legacy on `req.url`.
 */
export function originalHostPrefix(c: Context<AppEnv>): string {
  const { routerBasePath } = c.get('deps').config
  const url = new URL(c.req.url)
  const prefix = (url.pathname + url.search).startsWith(routerBasePath) ? routerBasePath : ''
  return `${getRequestOrigin(c).origin}${prefix}`
}
