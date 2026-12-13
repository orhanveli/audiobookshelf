import { createHmac, timingSafeEqual } from 'node:crypto'
import type { Context } from 'hono'
import type { AppEnv } from '../app'
import { json } from './json'
import { readCookie, REFRESH_COOKIE, setRefreshCookie } from './cookies'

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

/** What an OIDC route answers: a 302 (Express `res.redirect`), or a status with a text (`res.send(string)`) or JSON body. */
export type OidcStep = { redirect: string; cookies: OidcCookie[] } | { status: number; body: string | object; cookies: OidcCookie[] }

/** The signed cookie that replaces legacy's express-session for the OIDC authorization request (spec §5.2). */
export const OIDC_SESSION_COOKIE = 'oidc_session'
const OIDC_SESSION_MAX_AGE = 10 * 60 * 1000
const EPOCH = 'Thu, 01 Jan 1970 00:00:00 GMT'

const hmac = (secret: string, payload: string) => createHmac('sha256', secret).update(payload).digest('base64url')

/** `oidc_session`'s value: the JSON state, base64url, with an expiry and an HMAC-SHA256 under the token secret. */
export function signOidcSession(secret: string, state: string, now = Date.now()): string {
  if (!secret) throw new Error('[OidcAuth] No token secret to sign the sign-in session with')
  const payload = Buffer.from(JSON.stringify({ exp: now + OIDC_SESSION_MAX_AGE, state })).toString('base64url')
  return `${payload}.${hmac(secret, payload)}`
}

/** The JSON state of a valid, unexpired `oidc_session` value; undefined for anything else (and without a secret: an empty HMAC key is forgeable). */
export function readOidcSession(secret: string, value: string | undefined, now = Date.now()): string | undefined {
  if (!value || !secret) return undefined
  const [payload, mac, extra] = value.split('.')
  if (!payload || !mac || extra !== undefined) return undefined
  const expected = Buffer.from(hmac(secret, payload))
  const given = Buffer.from(mac)
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return undefined
  try {
    const { exp, state } = JSON.parse(Buffer.from(payload, 'base64url').toString()) as { exp?: unknown; state?: unknown }
    return typeof exp === 'number' && exp > now && typeof state === 'string' ? state : undefined
  } catch {
    return undefined
  }
}

/** Every cookie of the request, with `oidc_session` replaced by its verified state (or dropped). */
export function readOidcCookies(c: Context<AppEnv>, secret: string): Record<string, string> {
  const cookies: Record<string, string> = {}
  for (const name of ['auth_state', 'auth_cb', 'auth_method', 'openid_id_token']) {
    const value = readCookie(c, name)
    if (value !== undefined) cookies[name] = value
  }
  const session = readOidcSession(secret, readCookie(c, OIDC_SESSION_COOKIE))
  if (session !== undefined) cookies[OIDC_SESSION_COOKIE] = session
  return cookies
}

/** Express `res.cookie` / `res.clearCookie` (cookie package attribute order: Max-Age, Path, Expires, HttpOnly, Secure, SameSite). */
function expressCookie(cookie: OidcCookie): string {
  const path = cookie.path ?? '/'
  if (cookie.value === null) return `${cookie.name}=; Path=${path}; Expires=${EPOCH}`
  let out = `${cookie.name}=${encodeURIComponent(cookie.value)}`
  if (cookie.maxAge !== undefined) out += `; Max-Age=${Math.floor(cookie.maxAge / 1000)}`
  out += `; Path=${path}`
  if (cookie.maxAge !== undefined) out += `; Expires=${new Date(Date.now() + cookie.maxAge).toUTCString()}`
  if (cookie.httpOnly) out += '; HttpOnly'
  if (cookie.secure) out += '; Secure'
  if (cookie.sameSite) out += `; SameSite=${cookie.sameSite}`
  return out
}

/** The `encodeurl` package (Express `res.location`): percent-encode what a URL may not hold, keep valid `%XX` escapes. */
function encodeUrl(url: string): string {
  return url
    .replace(/(^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]|[\uD800-\uDBFF]([^\uDC00-\uDFFF]|$)/g, '$1�$2')
    .replace(/(?:[^\x21\x25\x26-\x3B\x3D\x3F-\x5B\x5D\x5F\x61-\x7A\x7E]|%(?:[^0-9A-Fa-f]|[0-9A-Fa-f][^0-9A-Fa-f]|$))+/g, encodeURI)
}

/** The `q` an Accept header gives a type (exact, `type/*` or `* /*`); 1 when there is no header, as `negotiator`. */
function quality(accept: string | undefined, type: string): number {
  if (!accept) return 1
  let best = 0
  for (const part of accept.split(',')) {
    const [range, ...params] = part.trim().split(';')
    const r = range!.trim().toLowerCase()
    if (r !== type && r !== `${type.split('/')[0]}/*` && r !== '*/*') continue
    const q = params.map((p) => p.trim()).find((p) => p.startsWith('q='))
    best = Math.max(best, q ? Number(q.slice(2)) || 0 : 1)
  }
  return best
}

/** Express 4 `res.redirect(url)`: 302, `Location` through encodeurl, a text or HTML body by the Accept header, no ETag. */
export function expressRedirect(c: Context<AppEnv>, url: string): Response {
  const address = encodeUrl(url)
  const accept = c.req.header('accept')
  const [text, html] = [quality(accept, 'text/plain'), quality(accept, 'text/html')]
  c.set('skipEtag', true)
  c.header('vary', 'Accept', { append: true })
  c.header('location', address)
  if (!text && !html) return c.body('', 302)
  if (text >= html) return c.body(`Found. Redirecting to ${address}`, 302, { 'content-type': 'text/plain; charset=utf-8' })
  const u = Bun.escapeHTML(address)
  return c.body(`<p>Found. Redirecting to <a href="${u}">${u}</a></p>`, 302, { 'content-type': 'text/html; charset=utf-8' })
}

/** Writes an OIDC step: its cookies (signing `oidc_session`, `refresh_token` as /login sets it), then the redirect or body. */
export function writeOidcStep(c: Context<AppEnv>, step: OidcStep, secret: string, refreshTokenExpiry: number): Response {
  for (const cookie of step.cookies) {
    if (cookie.name === REFRESH_COOKIE && cookie.value !== null) setRefreshCookie(c, cookie.value, refreshTokenExpiry)
    else if (cookie.name === OIDC_SESSION_COOKIE && cookie.value !== null) {
      c.header('set-cookie', expressCookie({ ...cookie, value: signOidcSession(secret, cookie.value), maxAge: OIDC_SESSION_MAX_AGE, httpOnly: true, sameSite: 'Lax' }), { append: true })
    } else c.header('set-cookie', expressCookie(cookie), { append: true })
  }
  if ('redirect' in step) return expressRedirect(c, step.redirect)
  if (typeof step.body === 'string') return c.body(step.body, step.status as 400, { 'content-type': 'text/html; charset=utf-8' })
  return json(c, step.body, step.status as 400)
}
