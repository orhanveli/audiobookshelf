import { createHash } from 'node:crypto'
import type { MiddlewareHandler } from 'hono'
import type { AppEnv } from '../app'

/** `etag@1.8.1` entity tag, weak: `W/"<byte length in hex>-<first 27 chars of the base64 SHA-1>"`. */
export const entityTag = (body: Uint8Array): string => `W/"${body.length.toString(16)}-${createHash('sha1').update(body).digest('base64').substring(0, 27)}"`

const NO_CACHE = /(?:^|,)\s*?no-cache\s*?(?:,|$)/

/** `fresh@0.5.2` parseTokenList: comma-separated tokens, spaces around them dropped. */
function tokens(list: string): string[] {
  return list.split(',').map((t) => t.replace(/^ +| +$/g, ''))
}

/** `fresh@0.5.2`: does the request's conditional state match the response's validators? */
export function isFresh(request: Headers, response: { etag: string | null; lastModified: string | null }): boolean {
  const modifiedSince = request.get('if-modified-since')
  const noneMatch = request.get('if-none-match')
  if (!modifiedSince && !noneMatch) return false

  // end-to-end reload requests always get a full response
  const cacheControl = request.get('cache-control')
  if (cacheControl && NO_CACHE.test(cacheControl)) return false

  if (noneMatch && noneMatch !== '*') {
    const { etag } = response
    if (!etag) return false
    if (!tokens(noneMatch).some((m) => m === etag || m === `W/${etag}` || `W/${m}` === etag)) return false
  }

  if (modifiedSince) {
    const lastModified = response.lastModified
    if (!lastModified || !(Date.parse(lastModified) <= Date.parse(modifiedSince))) return false
  }
  return true
}

/**
 * What Express does in `res.send`: add a weak ETag to every response that has a body and none yet, and for a
 * fresh GET/HEAD with a 2xx status answer 304 instead (headers set so far stay, content headers go).
 * Replaces hono/etag, whose tag format differs and which ignores request `Cache-Control: no-cache`.
 * Responses that legacy sends outside `res.send` (finalhandler's 404 page) set `skipEtag`.
 * shortcut: buffers the whole body to hash it (as Express does for `res.send`); stream big files without this middleware.
 */
export const expressEtag: MiddlewareHandler<AppEnv> = async (c, next) => {
  await next()
  if (c.get('skipEtag')) return
  const res = c.res
  if (res.body === null) return

  let etag = res.headers.get('etag')
  if (!etag) {
    const bytes = new Uint8Array(await res.clone().arrayBuffer())
    etag = entityTag(bytes)
    res.headers.set('etag', etag)
    // Hono answers HEAD by rewrapping the GET response with a null body, which would send Content-Length: 0; Express sends the body's length.
    if (c.req.method === 'HEAD' && !res.headers.has('content-length')) res.headers.set('content-length', String(bytes.length))
  }

  const method = c.req.method
  const cacheable = (res.status >= 200 && res.status < 300) || res.status === 304
  if ((method === 'GET' || method === 'HEAD') && cacheable && isFresh(c.req.raw.headers, { etag, lastModified: res.headers.get('last-modified') })) {
    await res.body.cancel()
    // The response setter copies the old headers over the new response, so strip the content headers afterwards.
    c.res = new Response(null, { status: 304, statusText: 'Not Modified' })
    for (const name of ['content-type', 'content-length', 'transfer-encoding']) c.res.headers.delete(name)
  }
}
