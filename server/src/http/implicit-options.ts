import type { Context, Hono } from 'hono'

const METHODS_FOR_ALLOW = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'])

/**
 * Express's automatic OPTIONS (router/index.js `sendOptionsResponse`): when nothing answered an OPTIONS request but the
 * path matches routes for other methods, respond 200 with `Allow: <methods>` and the same text as the body, sent via
 * `res.send` (so text/html, ETag and the parity headers apply). Methods come from the app's registered routes, in
 * registration order, GET adding HEAD right after it, without duplicates; middleware (`app.use`) is not a route.
 * Use as `app.notFound((c) => implicitOptions(app, c) ?? notFound(c))`.
 * shortcut: methods outside GET/HEAD/POST/PUT/PATCH/DELETE (and `app.all`) are not listed; legacy registers only those.
 */
export function implicitOptions(app: Hono<any>, c: Context): Response | undefined {
  if (c.req.method !== 'OPTIONS') return undefined
  const allow: string[] = []
  const add = (m: string) => allow.includes(m) || allow.push(m)
  for (const r of app.routes) {
    if (!METHODS_FOR_ALLOW.has(r.method)) continue
    // hono-base registers `[handler, route]` with the router, so a match carries the very RouterRoute from `app.routes`
    // (middleware matches carry their own routes, which have method ALL and are skipped above). This relies on the same
    // `[[handler, route], params]` match shape as Hono's `hono/route` `matchedRoutes`; the tests guard it on a Hono upgrade.
    const matched = app.router.match(r.method, c.req.path)[0] as unknown as [[unknown, unknown], unknown][]
    if (!matched.some(([[, route]]) => route === r)) continue
    add(r.method)
    if (r.method === 'GET') add('HEAD')
  }
  if (!allow.length) return undefined
  const body = allow.join(',')
  return c.body(body, 200, { allow: body, 'content-type': 'text/html; charset=utf-8' })
}
