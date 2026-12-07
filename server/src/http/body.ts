import type { Context, MiddlewareHandler } from 'hono'
import type { AppEnv } from '../app'
import { errorPage } from './not-found'

/** Thrown for a request body Express's body-parser would reject; `parseBody` callers turn it into `badBodyResponse`. */
export class BadBodyError extends Error {
  constructor(readonly status: 400 | 413 = 400) {
    super()
  }
}

// Server.js: `express.urlencoded({ limit: '5mb' })`, `express.json({ limit: '10mb' })` (body-parser's `bytes` = MiB).
const LIMITS: Record<string, number> = { 'application/x-www-form-urlencoded': 5 * 1024 * 1024, 'application/json': 10 * 1024 * 1024 }

/**
 * `req.body` as legacy gets it from `express.urlencoded({ extended: true })` + `express.json()`: a JSON object/array
 * (strict mode) for `application/json`, form fields for `application/x-www-form-urlencoded`, and `{}` for anything else.
 * Over the legacy size limit it is a 413 (`BadBodyError`), judged from `Content-Length` before the body is read.
 * shortcut: a chunked body (no Content-Length) is only measured after it has been buffered, and urlencoded is flat
 * (no qs `a[b]=c` nesting); nothing in auth reads nested fields. Add both when a route needs them.
 */
export async function parseBody(c: Context): Promise<Record<string, unknown>> {
  const type = (c.req.header('content-type') ?? '').split(';')[0]!.trim().toLowerCase()
  if (type !== 'application/json' && type !== 'application/x-www-form-urlencoded') return {}
  const limit = LIMITS[type]!
  const declared = Number(c.req.header('content-length'))
  if (declared > limit) throw new BadBodyError(413)
  const text = await c.req.text()
  if (Buffer.byteLength(text, 'utf8') > limit) throw new BadBodyError(413)
  if (!text) return {}
  if (type === 'application/x-www-form-urlencoded') return Object.fromEntries(new URLSearchParams(text))
  try {
    const value = JSON.parse(text)
    if (value === null || typeof value !== 'object') throw new BadBodyError()
    return value as Record<string, unknown>
  } catch {
    throw new BadBodyError()
  }
}

/** finalhandler's production page for a body-parser error: 400 for a malformed body, 413 for one over the limit. */
export const badBodyResponse = (c: Context<any>, error: BadBodyError = new BadBodyError()): Response =>
  errorPage(c, error.status, error.status === 413 ? 'Payload Too Large' : 'Bad Request')

/** Express's body parsers run before every route: parse once into `c.var.body`, answer a malformed body with the 400 page. */
export const bodyParser: MiddlewareHandler<AppEnv> = async (c, next) => {
  try {
    c.set('body', await parseBody(c))
  } catch (error) {
    if (error instanceof BadBodyError) return badBodyResponse(c, error)
    throw error
  }
  await next()
}
