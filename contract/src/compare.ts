import { replacePathRoots } from './roots'
import type { Captured, ContractCase, Diff } from './types'

// `x-powered-by` is here so its absence is compared: legacy disables it (`app.disable('x-powered-by')`).
const EXACT_HEADERS = ['content-type', 'content-security-policy', 'x-content-type-options', 'x-powered-by', 'referrer-policy', 'cache-control', 'location', 'content-disposition', 'www-authenticate', 'content-encoding', 'vary', 'allow', 'ratelimit-policy', 'ratelimit-limit', 'ratelimit-remaining', 'accept-ranges', 'content-range', 'last-modified', 'content-length', 'x-accel-redirect']
/**
 * Rate-limit headers whose value is seconds left in the window, so it moves with the clock and with the instant each
 * server started its window (header name -> reason). Compared as present-on-both-sides and a whole number of seconds,
 * never by value. `ratelimit-policy`, `-limit` and `-remaining` are deterministic and compared exactly above.
 */
export const SECONDS_LEFT_HEADERS: Record<string, string> = {
  'ratelimit-reset': 'seconds until the window ends; depends on when each server saw its first hit',
  'retry-after': 'only sent on a 429; computed from the same reset time as ratelimit-reset (which is omitted at 0)'
}
const WHOLE_SECONDS = /^\d+$/
const secondsShape = (v: string | undefined) => (v === undefined ? undefined : WHOLE_SECONDS.test(v) ? '<seconds>' : v)

const CORS_PREFIX = 'access-control-'
const ALLOWED = '\u0000allowed'
const dec = new TextDecoder()
const MASKED = '<MASKED>'
const mask = (text: string, sources: string[]) => sources.reduce((t, src) => t.replace(new RegExp(src, 'g'), MASKED), text)
// Text bodies a `bodyMasks` entry may touch: JSON is compared parsed, binary is never masked.
// JSON, text/*, and XML text types (application/xml, application/<x>+xml); image/svg+xml and the like are not matched.
const isTextType = (type: string | undefined) => /^(?:text\/|(?:application\/json|application\/(?:[^;\s\/]+\+)?xml)(?:[;\s]|$))/i.test(type ?? '')
const isMaskableText = (c: Captured) => !isJson(c) && isTextType(c.headers['content-type'])

/**
 * Cookies legacy sets that the rewrite deliberately does not (name -> reason). Dropped from both sides before comparing;
 * only these exact names, so every other cookie difference (a missing `refresh_token`, changed flags) is still reported.
 * R19(a): `connect.sid` is the express-session id that legacy's passport sets on /login and /logout. Legacy never uses it
 * to authenticate /api (JWT only); spec section 5 drops express-session (OIDC state moves to signed cookies).
 */
export const IGNORED_COOKIES: Record<string, string> = {
  'connect.sid': 'express-session id, dropped by the spec (section 5); legacy never authenticates with it',
  oidc_session: "the signed cookie that replaces express-session's `connect.sid` for OIDC state (spec section 5.2); legacy never sets it"
}

/** Cookie names + attributes, without the cookie values and without the time-dependent Expires value (Max-Age is compared). */
function cookieShape(raw: string | undefined): string[] | undefined {
  if (raw === undefined) return undefined
  const kept = raw.split('\n').filter((c) => !Object.hasOwn(IGNORED_COOKIES, c.split(';')[0]!.split('=')[0]!.trim()))
  // Nothing left after the ignored cookies: same as no Set-Cookie header at all.
  if (kept.length === 0) return undefined
  return kept
    .map((c) => {
      const [nameValue = '', ...attrs] = c.split(';').map((s) => s.trim())
      const name = nameValue.split('=')[0]
      const flags = attrs.map((a) => {
        const [k = '', v] = a.split('=')
        return k.toLowerCase() === 'expires' || v === undefined ? k.toLowerCase() : `${k.toLowerCase()}=${v}`
      })
      return [name, ...flags.sort()].join(';')
    })
    .sort()
}

function isJson(c: Captured) {
  return (c.headers['content-type'] ?? '').toLowerCase().startsWith('application/json')
}

const ARRAY_INDEX = /^(0|[1-9]\d*)$/

function removePointer(root: unknown, pointer: string) {
  const parts = pointer.split('/').slice(1).map((p) => p.replace(/~1/g, '/').replace(/~0/g, '~'))
  let node: any = root
  for (const p of parts.slice(0, -1)) {
    if (node === null || typeof node !== 'object') return
    // On an array only a canonical index is a valid segment (Number('') would be 0, Number('-0') 0, ...).
    if (Array.isArray(node) && !ARRAY_INDEX.test(p)) return
    node = node[p]
  }
  const last = parts[parts.length - 1]
  if (node === null || typeof node !== 'object' || last === undefined) return
  // Arrays keep their length so later indexes in `allow` stay valid.
  if (Array.isArray(node)) {
    if (ARRAY_INDEX.test(last) && Number(last) < node.length) node[Number(last)] = ALLOWED
  } else delete node[last]
}

/** First difference between two parsed JSON values; object key order counts. */
function firstDiff(a: any, b: any, path = ''): { path: string; legacy: unknown; next: unknown } | null {
  if (a === b) return null
  const objA = a !== null && typeof a === 'object'
  const objB = b !== null && typeof b === 'object'
  if (!objA || !objB || Array.isArray(a) !== Array.isArray(b)) return { path, legacy: a, next: b }
  if (Array.isArray(a)) {
    if (a.length !== b.length) return { path, legacy: a, next: b }
    for (let i = 0; i < a.length; i++) {
      const d = firstDiff(a[i], b[i], `${path}/${i}`)
      if (d) return d
    }
    return null
  }
  const ka = Object.keys(a)
  const kb = Object.keys(b)
  if (ka.join('\u0000') !== kb.join('\u0000')) return { path, legacy: ka, next: kb }
  for (const k of ka) {
    const d = firstDiff(a[k], b[k], `${path}/${k.replace(/~/g, '~0').replace(/\//g, '~1')}`)
    if (d) return d
  }
  return null
}

/** Apply `allow` pointers to parsed values of both sides, then return the first remaining difference. */
export function diffParsed(legacy: unknown, next: unknown, allow: string[]) {
  const a = structuredClone(legacy)
  const b = structuredClone(next)
  for (const p of allow) {
    removePointer(a, p)
    removePointer(b, p)
  }
  return firstDiff(a, b)
}

export function compareResponses(a: Captured, b: Captured, c: ContractCase): Diff[] {
  const diffs: Diff[] = []
  if (a.status !== b.status) diffs.push({ kind: 'status', legacy: a.status, next: b.status })

  const corsHeaders = [...new Set([...Object.keys(a.headers), ...Object.keys(b.headers)].filter((h) => h.startsWith(CORS_PREFIX)))].sort()
  // A mask on a header that is not compared by value (set-cookie, etag, the seconds headers) would silently do nothing.
  for (const name of Object.keys(c.headerMasks ?? {})) {
    if (!EXACT_HEADERS.includes(name.toLowerCase()) && !name.toLowerCase().startsWith(CORS_PREFIX)) throw new Error(`case "${c.name}": headerMasks "${name}" is not a header compared by value`)
  }
  const masks = Object.fromEntries(Object.entries(c.headerMasks ?? {}).map(([name, src]) => [name.toLowerCase(), [src]]))
  const header = (side: Captured, h: string) => (side.headers[h] === undefined || !masks[h] ? side.headers[h] : mask(side.headers[h], masks[h]))
  for (const h of [...EXACT_HEADERS, ...corsHeaders]) {
    if (header(a, h) !== header(b, h)) diffs.push({ kind: 'header', path: h, legacy: header(a, h), next: header(b, h) })
  }
  for (const h of Object.keys(SECONDS_LEFT_HEADERS)) {
    if (secondsShape(a.headers[h]) !== secondsShape(b.headers[h])) diffs.push({ kind: 'header', path: h, legacy: a.headers[h], next: b.headers[h] })
  }
  if ((a.headers['etag'] !== undefined) !== (b.headers['etag'] !== undefined)) {
    diffs.push({ kind: 'header', path: 'etag', legacy: a.headers['etag'], next: b.headers['etag'] })
  }
  const ca = cookieShape(a.headers['set-cookie'])
  const cb = cookieShape(b.headers['set-cookie'])
  if (JSON.stringify(ca) !== JSON.stringify(cb)) diffs.push({ kind: 'header', path: 'set-cookie', legacy: ca, next: cb })

  const textA = dec.decode(a.body)
  const textB = dec.decode(b.body)
  if (c.allow?.length && isJson(a) && isJson(b)) {
    let parsed: [unknown, unknown] | undefined
    try {
      parsed = [JSON.parse(textA), JSON.parse(textB)]
    } catch {
      // Not valid JSON despite the header: fall through to the byte compare.
    }
    if (parsed) {
      const d = diffParsed(parsed[0], parsed[1], c.allow)
      if (d) {
        diffs.push({ kind: 'body', ...d })
        return diffs
      }
      // An allowed value really differs, so bytes must differ there: parsed compare is all we can ask.
      if (diffParsed(parsed[0], parsed[1], [])) return diffs
      // Nothing allowed differs, so fall through to the byte compare. It catches what JSON.parse hides:
      // number formatting, escapes, whitespace, duplicate keys, big ints, and order of integer-like keys.
    }
  }
  if (c.bodyMasks?.length && isMaskableText(a) && isMaskableText(b)) {
    const [ma, mb] = [mask(textA, c.bodyMasks), mask(textB, c.bodyMasks)]
    if (ma !== mb) diffs.push({ kind: 'body', legacy: ma, next: mb })
    return diffs
  }
  if (Buffer.compare(a.body, b.body) !== 0) diffs.push({ kind: 'body', legacy: textA, next: textB })
  return diffs
}

/** Replace each server's own temp roots (real path -> placeholder, e.g. `<CONFIG>`) so per-server paths don't differ by construction. Path-boundary only, see `replacePathRoots`. */
export function replaceRoots(text: string, roots: Record<string, string>): string {
  return replacePathRoots(text, roots)
}

/** Normalize a capture before compareResponses: bodies (JSON/text only, on raw text) and header values. */
export function normalizeCaptured(c: Captured, roots: Record<string, string>): Captured {
  const textual = isTextType(c.headers['content-type'])
  const body = textual ? new TextEncoder().encode(replaceRoots(dec.decode(c.body), roots)) : c.body
  const headers = Object.fromEntries(Object.entries(c.headers).map(([k, v]) => [k, replaceRoots(v, roots)]))
  // A placeholder is shorter or longer than the path it replaces, so a Content-Length that matched the raw body follows the normalized one
  // (otherwise two servers with temp dirs of different length would differ by construction). A HEAD's length (empty body) stays as sent.
  if (headers['content-length'] === String(c.body.length)) headers['content-length'] = String(body.length)
  return { status: c.status, headers, body }
}
