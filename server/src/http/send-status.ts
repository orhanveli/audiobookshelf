import { STATUS_CODES } from 'node:http'
import type { Context } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import { entityTag } from './etag'

// What Express (`statuses`) and passport use; an unknown code falls back to its number, like `res.sendStatus`.
const statusText = (status: number): string => STATUS_CODES[status] ?? String(status)

/** Express `res.sendStatus(n)`: the status text as a `text/plain` body, so the ETag middleware tags it like `res.send`. */
export function sendStatus(c: Context, status: ContentfulStatusCode): Response {
  return c.body(statusText(status), status, { 'content-type': 'text/plain; charset=utf-8' })
}

/** Express `res.sendStatus(204)`: `send` tags the 'No Content' text with an ETag, then drops the body and its content headers. */
export function sendNoContent(c: Context): Response {
  return c.body(null, 204, { etag: entityTag(new TextEncoder().encode('No Content')) })
}

/** What passport's failure path does (`res.statusCode = n; res.end(STATUS_CODES[n])`): bare body, no content-type, no ETag. */
export function endStatus(c: Context<any>, status: ContentfulStatusCode): Response {
  c.set('skipEtag', true)
  // A stream: Bun adds a content-type to string, byte and Blob bodies, and `res.end` never sends one.
  const bytes = new TextEncoder().encode(statusText(status))
  return c.body(new ReadableStream({ start: (controller) => (controller.enqueue(bytes), controller.close()) }), status)
}
