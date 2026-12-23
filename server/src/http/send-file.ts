import { stat } from 'node:fs/promises'
import { STATUS_CODES } from 'node:http'
import { normalize, resolve, sep } from 'node:path'
import type { Context } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import type { AppEnv } from '../app'
import { logger } from '../lib/logger'
import { mimeTypeOf } from '../lib/mime'
import { contentDisposition } from './content-disposition'
import { isFresh } from './etag'
import { errorPage, notFound } from './not-found'

const CHARSET_TYPES = /^text\/|^application\/(javascript|json)/

/** Express 4 `res.type(type)`: `mime.lookup` for a bare extension, then `res.set('Content-Type')` appends a lowercase charset when the value has none. */
function expressType(type: string): string {
  const value = type.includes('/') ? type : mimeTypeOf(type).replace(/; charset=UTF-8$/, '')
  if (/;\s*charset\s*=/.test(value) || !CHARSET_TYPES.test(value.split(';')[0]!)) return value
  return `${value}; charset=utf-8`
}

export interface SendFileOptions {
  /** Sets `Content-Type` before anything else, as legacy `res.type(...)` does: a bare extension (`html`) is looked up, and `; charset=utf-8` is added for `text/*`, `application/json` and `application/javascript`. The default is the file extension's type. */
  contentType?: string
  /** `res.download(path, name)`: adds `Content-Disposition: attachment; filename=...` (an empty name falls back to the path). */
  download?: string
  /** Express `sendFile` option `headers`: set before the defaults, so these win (a `Cache-Control` here replaces `public, max-age=0`). */
  headers?: Record<string, string>
  /**
   * Express's callback form, `res.sendFile(path, cb)` / `res.download(path, name, cb)`: every error `send` reports (and the
   * `EISDIR` error for a directory) goes to `onError` instead of the finalhandler page, which answers the request itself.
   */
  onError?: (error: SendFileError) => Response | Promise<Response>
}

/**
 * What the callback gets: the HTTP status `send` gave the error (none for `EISDIR`), the fs error code when there was one
 * (`ENOENT`, ...), and the headers `send` had already set on the response (only for 412 and 416, which fail after them).
 */
export interface SendFileError {
  status?: ContentfulStatusCode
  code?: string
  headers: Headers
}

/**
 * Bun closes a connection that is quiet for `idleTimeout` seconds (10 by default); a big download whose client pauses
 * for a while, or an upload over a slow link, must not be cut off (Node, as legacy runs, has no such timeout).
 * No-op without a Bun server (unit tests call `app.request`).
 */
export function disableIdleTimeout(c: Context<AppEnv>): void {
  c.env?.server?.timeout(c.req.raw, 0)
}

/** `send@0.18.0` `parseTokenList`. */
function parseTokenList(value: string): string[] {
  const list: string[] = []
  let start = 0
  let end = 0
  for (let i = 0; i < value.length; i++) {
    switch (value.charCodeAt(i)) {
      case 0x20:
        if (start === end) start = end = i + 1
        break
      case 0x2c:
        if (start !== end) list.push(value.substring(start, end))
        start = end = i + 1
        break
      default:
        end = i + 1
    }
  }
  if (start !== end) list.push(value.substring(start, end))
  return list
}

const parseHttpDate = (value: string | null | undefined): number => (value ? Date.parse(value) : NaN)

interface ByteRange {
  start: number
  end: number
}

/** `range-parser@1.2.1` with `combine: true`: -1 when no range is satisfiable, -2 when the header is not a range, else the (merged) ranges. */
function parseRange(size: number, header: string): ByteRange[] | -1 | -2 {
  const index = header.indexOf('=')
  if (index === -1) return -2
  const ranges: Array<ByteRange & { index: number }> = []
  for (const part of header.slice(index + 1).split(',')) {
    const [first, second] = part.split('-')
    let start = parseInt(first!, 10)
    let end = parseInt(second!, 10)
    if (isNaN(start)) {
      start = size - end
      end = size - 1
    } else if (isNaN(end)) {
      end = size - 1
    }
    if (end > size - 1) end = size - 1
    if (isNaN(start) || isNaN(end) || start > end || start < 0) continue
    ranges.push({ start, end, index: ranges.length })
  }
  if (ranges.length < 1) return -1

  // combine overlapping and adjacent ranges
  const ordered = [...ranges].sort((a, b) => a.start - b.start)
  let j = 0
  for (let i = 1; i < ordered.length; i++) {
    const range = ordered[i]!
    const current = ordered[j]!
    if (range.start > current.end + 1) {
      ordered[++j] = range
    } else if (range.end > current.end) {
      current.end = range.end
      current.index = Math.min(current.index, range.index)
    }
  }
  ordered.length = j + 1
  return ordered.sort((a, b) => a.index - b.index).map(({ start, end }) => ({ start, end }))
}

const UP_PATH = /(?:^|[\\/])\.\.(?:[\\/]|$)/

/**
 * Express `res.sendFile(absPath)` / `res.download(absPath, name)` on top of `send@0.18.0`, with the same order of checks and
 * the same bytes: `Accept-Ranges`, `Cache-Control: public, max-age=0`, `Last-Modified`, weak ETag from size and mtime,
 * `If-Match` / `If-Unmodified-Since` (412), `If-None-Match` / `If-Modified-Since` (304), one range (206), an unsatisfiable
 * one (416, `Content-Range: bytes * /<size>`), several ranges or a stale `If-Range` (whole file, 200), `HEAD` without a body.
 * Errors are the finalhandler pages Express answers (`Not Found`, `Precondition Failed`, ...). A directory is the 404 route page.
 * The body is a slice of `Bun.file`, streamed from disk without reading it into memory.
 * Known gap: for 412/416 Express's `send` also clears the headers an earlier middleware set (CORS, ...); those stay here.
 */
export async function sendFile(c: Context<AppEnv>, absPath: string, opts: SendFileOptions = {}): Promise<Response> {
  disableIdleTimeout(c)
  c.set('skipEtag', true) // validators are set here, as `send` does; the ETag middleware must not buffer the body
  const fail = (status: ContentfulStatusCode, headers?: Headers, code?: string): Response | Promise<Response> => {
    if (opts.onError) return opts.onError({ status, code, headers: headers ?? new Headers() })
    headers?.forEach((value, key) => c.header(key, value))
    return errorPage(c, status, STATUS_CODES[status]!)
  }

  if (absPath.includes('\0')) return fail(400)
  // ".." is malicious without a root; a final segment starting with "." is a hidden file (send ignores those)
  if (UP_PATH.test(absPath)) return fail(403)
  const parts = normalize(absPath).split(sep)
  if (parts[parts.length - 1]![0] === '.' && parts.some((part) => part.length > 1 && part[0] === '.')) return fail(404)
  const path = resolve(absPath)

  let st: Awaited<ReturnType<typeof stat>>
  try {
    st = await stat(path)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENAMETOOLONG' || code === 'ENOENT' || code === 'ENOTDIR') return fail(404, undefined, code)
    logger.error(`[sendFile] stat failed for "${path}"`, error as Error)
    return fail(500, undefined, code)
  }
  if (st.isDirectory()) return opts.onError ? opts.onError({ code: 'EISDIR', headers: new Headers() }) : notFound(c)

  // headers, in the order send sets them (the user's win because they come first)
  const h = new Headers()
  if (opts.contentType) h.set('content-type', expressType(opts.contentType))
  if (opts.download !== undefined) h.set('content-disposition', contentDisposition(opts.download || path))
  for (const [name, value] of Object.entries(opts.headers ?? {})) {
    if (opts.download === undefined || name.toLowerCase() !== 'content-disposition') h.set(name, value)
  }
  if (!h.has('accept-ranges')) h.set('accept-ranges', 'bytes')
  if (!h.has('cache-control')) h.set('cache-control', 'public, max-age=0')
  const mtime = new Date(Math.round(st.mtimeMs)) // Node's `mtime` is rounded to the millisecond, Bun's is cut off
  if (!h.has('last-modified')) h.set('last-modified', mtime.toUTCString())
  if (!h.has('etag')) h.set('etag', `W/"${st.size.toString(16)}-${mtime.getTime().toString(16)}"`)
  if (!h.has('content-type')) h.set('content-type', mimeTypeOf(path))

  const request = c.req.raw.headers
  if (request.get('if-match') || request.get('if-unmodified-since') || request.get('if-none-match') || request.get('if-modified-since')) {
    if (isPreconditionFailure(request, h)) return fail(412, h)
    if (isFresh(request, { etag: h.get('etag'), lastModified: h.get('last-modified') })) {
      for (const name of ['content-encoding', 'content-language', 'content-length', 'content-range', 'content-type']) h.delete(name)
      return c.body(null, 304, Object.fromEntries(h))
    }
  }

  const size = st.size
  let start = 0
  let length = size
  let status: 200 | 206 = 200
  const rangeHeader = request.get('range')
  if (rangeHeader !== null && /^ *bytes=/.test(rangeHeader)) {
    let ranges = parseRange(size, rangeHeader)
    if (!isRangeFresh(request, h)) ranges = -2
    if (ranges === -1) {
      h.set('content-range', `bytes */${size}`)
      return fail(416, h)
    }
    if (ranges !== -2 && ranges.length === 1) {
      const range = ranges[0]!
      status = 206
      h.set('content-range', `bytes ${range.start}-${range.end}/${size}`)
      start = range.start
      length = range.end - range.start + 1
    }
  }

  h.set('content-length', String(length))
  const headers = Object.fromEntries(h)
  if (c.req.method === 'HEAD') return c.body(null, status, headers)
  return c.body(Bun.file(path).slice(start, start + length), status, headers)
}

function isPreconditionFailure(request: Headers, h: Headers): boolean {
  const match = request.get('if-match')
  if (match) {
    const etag = h.get('etag')
    return !etag || (match !== '*' && parseTokenList(match).every((m) => m !== etag && m !== `W/${etag}` && `W/${m}` !== etag))
  }
  const unmodifiedSince = parseHttpDate(request.get('if-unmodified-since'))
  if (!isNaN(unmodifiedSince)) {
    const lastModified = parseHttpDate(h.get('last-modified'))
    return isNaN(lastModified) || lastModified > unmodifiedSince
  }
  return false
}

function isRangeFresh(request: Headers, h: Headers): boolean {
  const ifRange = request.get('if-range')
  if (!ifRange) return true
  if (ifRange.includes('"')) {
    const etag = h.get('etag')
    return Boolean(etag && ifRange.includes(etag))
  }
  return parseHttpDate(h.get('last-modified')) <= parseHttpDate(ifRange)
}

/** `USE_X_ACCEL`: answer 204 with `X-Accel-Redirect` so the reverse proxy serves the file itself (legacy `LibraryItemController`, `CacheManager`, ...). */
export function xAccelResponse(c: Context<AppEnv>, absPath: string): Response | null {
  const { xAccel } = c.get('deps').config
  if (!xAccel) return null
  const uri = new URL('/', 'file://')
  // an assignment, so URL control characters such as # are read as part of the path (legacy `encodeUriPath`)
  // the assignment keeps a `%`, which the proxy would decode (upstream #5420, #5258)
  uri.pathname = xAccel + absPath.replaceAll('%', '%25')
  logger.debug(`Use X-Accel to serve static file ${uri.pathname}`)
  c.set('skipEtag', true)
  return c.body(null, 204, { 'x-accel-redirect': uri.pathname })
}

/**
 * Legacy `fs.createReadStream(path).pipe(res)` (covers, backups, ...): no Range, no ETag, no Last-Modified, no Content-Length (chunked).
 * A missing file is the caller's check, as in legacy. HEAD: legacy sends neither Content-Length nor Transfer-Encoding; Hono answers
 * HEAD with a null body, for which Bun writes `Content-Length: 0` (a streamed body would be chunked): no Bun response omits both.
 */
export function pipeFile(c: Context<AppEnv>, absPath: string, contentType: string): Response {
  disableIdleTimeout(c)
  c.set('skipEtag', true)
  // A direct stream flushed per chunk: Bun would buffer a small file body that ends at once and add a Content-Length; Express sends chunked.
  const body = new ReadableStream({
    type: 'direct',
    async pull(controller: { write(chunk: Uint8Array): void; flush(): unknown; close(): void }) {
      try {
        for await (const chunk of Bun.file(absPath).stream()) {
          controller.write(chunk)
          await controller.flush()
        }
      } catch (error) {
        // The file went away after the caller's check (or failed mid-read): Bun would print the raw error and reset the connection.
        logger.error(`[pipeFile] Failed to stream "${absPath}"`, error)
      }
      controller.close()
    }
  } as never)
  return c.body(body, 200, { 'content-type': contentType })
}
