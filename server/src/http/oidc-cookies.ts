import { createHmac, timingSafeEqual } from 'node:crypto'
import type { Context } from 'hono'
import type { AppEnv } from '../app'
import { json } from './json'
import { OIDC_SESSION_COOKIE, type OidcCookie, type OidcStep } from '../services/users-auth/oidc'
import { readCookie, REFRESH_COOKIE, setRefreshCookie } from './cookies'

/** `oidc_session` (spec §5.2) lives 10 minutes. */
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

/** Splits on `sep` outside double quotes (negotiator `splitMediaTypes` / `splitParameters`). */
function splitQuoted(str: string, sep: string): string[] {
  const parts: string[] = []
  for (const piece of str.split(sep)) {
    const last = parts.length - 1
    if (last >= 0 && (parts[last]!.match(/"/g)?.length ?? 0) % 2 === 1) parts[last] += sep + piece
    else parts.push(piece)
  }
  return parts
}

/** negotiator 0.6.3 `parseAccept` (`lib/mediaType.js`): type, subtype, parameters before `q`, `q`, header index. */
function parseAccept(accept: string) {
  const out: Array<{ type: string; subtype: string; params: Record<string, string>; q: number; o: number }> = []
  splitQuoted(accept, ',').forEach((entry, o) => {
    const match = /^\s*([^\s/;]+)\/([^;\s]+)\s*(?:;(.*))?$/.exec(entry.trim())
    if (!match) return
    const params: Record<string, string> = {}
    let q = 1
    for (const pair of match[3] ? splitQuoted(match[3], ';').map((p) => p.trim()) : []) {
      const at = pair.indexOf('=')
      const key = (at === -1 ? pair : pair.slice(0, at)).toLowerCase()
      const raw = at === -1 ? '' : pair.slice(at + 1)
      const value = raw[0] === '"' && raw[raw.length - 1] === '"' ? raw.slice(1, -1) : raw
      if (key === 'q') {
        q = parseFloat(value)
        break
      }
      params[key] = value
    }
    out.push({ type: match[1]!, subtype: match[2]!, params, q, o })
  })
  return out
}

/**
 * Express `res.format({ text, html, default })` as `res.redirect` uses it (accepts 1.3 + negotiator 0.6.3): the provided type
 * whose best-matching Accept entry (most specific, then highest q, then latest) ranks first by q, specificity, header order,
 * then provided order; `text` without an Accept header; `undefined` when nothing is acceptable.
 */
export function negotiateRedirectBody(accept: string | undefined): 'text' | 'html' | undefined {
  if (!accept) return 'text'
  const entries = parseAccept(accept)
  const ranked = (['text/plain', 'text/html'] as const).map((provided, i) => {
    const [type, subtype] = provided.split('/')
    let best = { s: 0, q: 0, o: -1, i }
    for (const e of entries) {
      let sp = 0
      if (e.type.toLowerCase() === type) sp |= 4
      else if (e.type !== '*') continue
      if (e.subtype.toLowerCase() === subtype) sp |= 2
      else if (e.subtype !== '*') continue
      const keys = Object.keys(e.params)
      if (keys.length > 0) {
        if (!keys.every((k) => e.params[k] === '*' || (e.params[k] ?? '').toLowerCase() === '')) continue
        sp |= 1
      }
      if ((best.s - sp || best.q - e.q || best.o - e.o) < 0) best = { s: sp, q: e.q, o: e.o, i }
    }
    return best
  })
  const winner = ranked.filter((p) => p.q > 0).sort((a, b) => b.q - a.q || b.s - a.s || a.o - b.o || a.i - b.i)[0]
  return winner ? (winner.i === 0 ? 'text' : 'html') : undefined
}

/** The `escape-html` package, as Express escapes the redirect body. */
const escapeHtml = (str: string) => str.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!)

/** Express 4 `res.redirect(url)`: 302, `Location` through encodeurl, a text or HTML body by the Accept header, no ETag. */
export function expressRedirect(c: Context<AppEnv>, url: string): Response {
  const address = encodeUrl(url)
  c.set('skipEtag', true)
  c.header('vary', 'Accept', { append: true })
  c.header('location', address)
  const body = negotiateRedirectBody(c.req.header('accept'))
  if (body === 'text') return c.body(`Found. Redirecting to ${address}`, 302, { 'content-type': 'text/plain; charset=utf-8' })
  if (body === 'html') {
    const u = escapeHtml(address)
    return c.body(`<p>Found. Redirecting to <a href="${u}">${u}</a></p>`, 302, { 'content-type': 'text/html; charset=utf-8' })
  }
  return c.body('', 302)
}

/** Passport's `strategy.redirect(url)` (`passport/lib/middleware/authenticate.js`): 302, `Location` as given, `Content-Length: 0`. */
function passportRedirect(c: Context<AppEnv>, url: string): Response {
  c.set('skipEtag', true)
  return c.body(null, 302, { location: url, 'content-length': '0' })
}

/** Writes an OIDC step: its cookies (signing `oidc_session`, `refresh_token` as /login sets it), then the redirect or body. */
export function writeOidcStep(c: Context<AppEnv>, step: OidcStep, secret: string, refreshTokenExpiry: number): Response {
  for (const cookie of step.cookies) {
    if (cookie.name === REFRESH_COOKIE && cookie.value !== null) setRefreshCookie(c, cookie.value, refreshTokenExpiry)
    else if (cookie.name === OIDC_SESSION_COOKIE && cookie.value !== null) {
      c.header('set-cookie', expressCookie({ ...cookie, value: signOidcSession(secret, cookie.value), maxAge: OIDC_SESSION_MAX_AGE, httpOnly: true, sameSite: 'Lax' }), { append: true })
    } else c.header('set-cookie', expressCookie(cookie), { append: true })
  }
  if ('redirect' in step) return step.bare ? passportRedirect(c, step.redirect) : expressRedirect(c, step.redirect)
  if (typeof step.body === 'string') return c.body(step.body, step.status as 400, { 'content-type': 'text/html; charset=utf-8' })
  return json(c, step.body, step.status as 400)
}
