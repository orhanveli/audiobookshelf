import type { Context } from 'hono'
import { getCookie } from 'hono/cookie'

export const REFRESH_COOKIE = 'refresh_token'
const EPOCH = 'Thu, 01 Jan 1970 00:00:00 GMT'

/** Legacy `isRequestSecure`: behind a TLS-terminating proxy that says so with `x-forwarded-proto` (list or single value). */
export const isRequestSecure = (c: Context): boolean => (c.req.header('x-forwarded-proto') ?? '').toLowerCase().split(',').some((p) => p.trim() === 'https')

export const readCookie = (c: Context, name: string): string | undefined => getCookie(c, name)

/**
 * Express `res.cookie(name, value, { httpOnly, secure, sameSite: 'lax', maxAge, path: '/' })`, attribute order of the
 * `cookie` package. Written by hand because hono's `setCookie` caps Max-Age at 400 days and REFRESH_TOKEN_EXPIRY is not capped.
 */
export function setRefreshCookie(c: Context, token: string, maxAgeSeconds: number): void {
  const expires = new Date(Date.now() + maxAgeSeconds * 1000).toUTCString()
  const secure = isRequestSecure(c) ? '; Secure' : ''
  c.header('set-cookie', `${REFRESH_COOKIE}=${encodeURIComponent(token)}; Max-Age=${Math.floor(maxAgeSeconds)}; Path=/; Expires=${expires}; HttpOnly${secure}; SameSite=Lax`, { append: true })
}

/** Express `res.clearCookie(name, { path: '/' })`. */
export function clearCookie(c: Context, name: string): void {
  c.header('set-cookie', `${name}=; Path=/; Expires=${EPOCH}`, { append: true })
}
