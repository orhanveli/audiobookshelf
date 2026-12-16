import type { Context } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import type { AppEnv } from '../app'

// encodeurl@1.0.2: percent-encode what a URL cannot contain, leave valid %XX alone, replace lone surrogates.
const ENCODE_CHARS = /(?:[^\x21\x25\x26-\x3B\x3D\x3F-\x5B\x5D\x5F\x61-\x7A\x7E]|%(?:[^0-9A-Fa-f]|[0-9A-Fa-f][^0-9A-Fa-f]|$))+/g
const LONE_SURROGATE = /(^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]|[\uD800-\uDBFF]([^\uDC00-\uDFFF]|$)/g
export const encodeUrl = (url: string): string => url.replace(LONE_SURROGATE, '$1�$2').replace(ENCODE_CHARS, encodeURI)

// escape-html@1.0.3
const HTML_ESCAPES: Record<string, string> = { '"': '&quot;', '&': '&amp;', "'": '&#39;', '<': '&lt;', '>': '&gt;' }
export const escapeHtml = (text: string): string => text.replace(/["'&<>]/g, (ch) => HTML_ESCAPES[ch]!)

/** finalhandler@1.2.0 `createHtmlDocument`. */
export const htmlDocument = (message: string): string => {
  const body = escapeHtml(message).replace(/\n/g, '<br>').replace(/\x20{2}/g, ' &nbsp;')
  return `<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<title>Error</title>\n</head>\n<body>\n<pre>${body}</pre>\n</body>\n</html>\n`
}

/**
 * Legacy has no catch-all route, so an unmatched request ends in Express's finalhandler (which also answers for
 * the static handlers and the client dist that this server does not have yet). It names the request URL as it
 * arrived, before Server.js prefixes the base path, so the pathname comes from the raw URL, not from routing.
 * Deliberately not sent through the ETag middleware: finalhandler writes the response itself.
 * shortcut: the pathname is WHATWG-normalised by `new URL` (dot segments, a few encodings), Express prints the raw
 * request line; they only differ for unusual paths. Revisit if a contract case ever needs the raw form.
 */
export function notFound(c: Context<AppEnv>): Response {
  return errorPage(c, 404, `Cannot ${c.req.method} ${encodeUrl(new URL(c.req.url).pathname)}`)
}

/** What finalhandler writes for an error or a missing route in production: the HTML page, no ETag. */
export function errorPage(c: Context<any>, status: ContentfulStatusCode, message: string): Response {
  c.set('skipEtag', true)
  const body = htmlDocument(message)
  return c.body(body, status, {
    // Replaces the frame-ancestors policy: legacy sets this after its own middleware did.
    'content-security-policy': "default-src 'none'",
    'x-content-type-options': 'nosniff',
    'content-type': 'text/html; charset=utf-8',
    'content-length': String(Buffer.byteLength(body, 'utf8'))
  })
}
