import { outgoingSignal } from '../../lib/outgoing'

/** The `fetch` every provider takes, so unit tests replay recorded responses. */
export type Fetch = typeof fetch

/** Provider payloads are untyped JSON or scraped HTML, read the way legacy reads them. */
export type Raw = any

/** What legacy's axios 0.27 rejects with: its message, and `response` when the server answered with a non-2xx status. */
export class HttpError extends Error {
  constructor(
    message: string,
    readonly response?: { status: number; headers: Headers }
  ) {
    super(message)
  }
}

export interface GetOptions {
  /** ms; none when unset (axios' default `timeout: 0`). */
  timeout?: number
  headers?: Record<string, string>
}

/**
 * Legacy `axios.get(url, config).then((res) => res.data)`: rejects on a non-2xx status or after `timeout`; resolves the data. A JSON
 * body is parsed and anything else stays text, whatever `responseType` legacy passed (axios 0.27 `transitional.forcedJSONParsing`).
 * shortcut: `timeout` bounds the whole request (axios 0.27 arms it on the socket); provider answers are small, so the two agree.
 */
export async function httpGet(fetchFn: Fetch, url: string, { timeout, headers }: GetOptions = {}): Promise<Raw> {
  let res: Response
  let text: string
  try {
    res = await fetchFn(url, { headers, signal: outgoingSignal(timeout ? AbortSignal.timeout(timeout) : null) })
    text = await res.text()
  } catch (error) {
    if (error instanceof DOMException && error.name === 'TimeoutError') throw new HttpError(`timeout of ${timeout}ms exceeded`)
    throw new HttpError(error instanceof Error ? error.message : String(error))
  }
  if (res.status < 200 || res.status >= 300) throw new HttpError(`Request failed with status code ${res.status}`, { status: res.status, headers: res.headers })
  if (!text) return text
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

/** axios 0.27 `buildURL` encoding of a plain `params` object (`helpers/buildURL.js`): `null`/`undefined` values are skipped. */
const encode = (val: string) => encodeURIComponent(val).replace(/%3A/gi, ':').replace(/%24/g, '$').replace(/%2C/gi, ',').replace(/%20/g, '+').replace(/%5B/gi, '[').replace(/%5D/gi, ']')

export function withAxiosParams(url: string, params: Record<string, string | number | undefined | null>): string {
  const serialized = Object.entries(params)
    .filter(([, v]) => v !== null && v !== undefined)
    .map(([k, v]) => `${encode(k)}=${encode(String(v))}`)
    .join('&')
  return serialized ? url + (url.includes('?') ? '&' : '?') + serialized : url
}

/** Error message as legacy's `error.message` logs show it. */
export const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))
