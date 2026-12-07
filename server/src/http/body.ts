import type { Context, MiddlewareHandler } from 'hono'
import type { AppEnv } from '../app'
import { htmlDocument } from './not-found'

/** Thrown for a request body Express's body-parser would reject; `parseBody` callers turn it into `badBodyResponse`. */
export class BadBodyError extends Error {}

/**
 * `req.body` as legacy gets it from `express.urlencoded({ extended: true })` + `express.json()`: a JSON object/array
 * (strict mode) for `application/json`, form fields for `application/x-www-form-urlencoded`, and `{}` for anything else.
 * shortcut: no 10mb/5mb size limit (Bun's own request limit applies) and urlencoded is flat (no qs `a[b]=c` nesting);
 * nothing in auth reads nested fields. Add both when a route needs them.
 */
export async function parseBody(c: Context): Promise<Record<string, unknown>> {
  const type = (c.req.header('content-type') ?? '').split(';')[0]!.trim().toLowerCase()
  if (type !== 'application/json' && type !== 'application/x-www-form-urlencoded') return {}
  const text = await c.req.text()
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

/** finalhandler's production page for a body-parser 400. */
export function badBodyResponse(c: Context<any>): Response {
  c.set('skipEtag', true)
  const body = htmlDocument('Bad Request')
  return c.body(body, 400, {
    'content-security-policy': "default-src 'none'",
    'x-content-type-options': 'nosniff',
    'content-type': 'text/html; charset=utf-8',
    'content-length': String(Buffer.byteLength(body, 'utf8'))
  })
}

/** Express's body parsers run before every route: parse once into `c.var.body`, answer a malformed body with the 400 page. */
export const bodyParser: MiddlewareHandler<AppEnv> = async (c, next) => {
  try {
    c.set('body', await parseBody(c))
  } catch (error) {
    if (error instanceof BadBodyError) return badBodyResponse(c)
    throw error
  }
  await next()
}
