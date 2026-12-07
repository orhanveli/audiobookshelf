import type { Context } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'

const STATUS_TEXT: Partial<Record<ContentfulStatusCode, string>> = { 200: 'OK', 400: 'Bad Request', 401: 'Unauthorized', 500: 'Internal Server Error' }

/** Express `res.sendStatus(n)`: the status text as a `text/plain` body, so the ETag middleware tags it like `res.send`. */
export function sendStatus(c: Context, status: ContentfulStatusCode): Response {
  return c.body(STATUS_TEXT[status]!, status, { 'content-type': 'text/plain; charset=utf-8' })
}

/** What passport's failure path does (`res.statusCode = n; res.end(STATUS_CODES[n])`): bare body, no content-type, no ETag. */
export function endStatus(c: Context<any>, status: ContentfulStatusCode): Response {
  c.set('skipEtag', true)
  // A stream: Bun adds a content-type to string, byte and Blob bodies, and `res.end` never sends one.
  const bytes = new TextEncoder().encode(STATUS_TEXT[status]!)
  return c.body(new ReadableStream({ start: (controller) => (controller.enqueue(bytes), controller.close()) }), status)
}
