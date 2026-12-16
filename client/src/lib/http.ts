import { routerBasePath } from '@/config'
import { session } from '@/stores/session'

/** A non-2xx response. `data` is the parsed JSON body, the text body, or `null` when empty. */
export class ApiError extends Error {
  readonly status: number
  readonly data: unknown
  readonly response: Response

  constructor(response: Response, data: unknown) {
    super(`Request failed with status ${response.status}`)
    this.name = 'ApiError'
    this.status = response.status
    this.data = data
    this.response = response
  }
}

/** The server's error text (legacy `error.response.data`, when it is a string), otherwise `fallback`. */
export const apiErrorText = (error: unknown, fallback = ''): string => (error instanceof ApiError && typeof error.data === 'string' && error.data) || fallback

export interface ApiRequest {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'
  query?: Record<string, string | number | boolean | null | undefined>
  body?: unknown
  headers?: Record<string, string>
  responseType?: 'json' | 'text' | 'blob' | 'arraybuffer'
  timeoutMs?: number
  signal?: AbortSignal
}

let onAuthFailure: () => void = () => {}
let refreshing: Promise<string> | null = null

/** Task 3 passes a function that navigates to `/login` (no `redirect`, like the legacy interceptor). */
export function configureHttp(opts: { onAuthFailure: () => void }): void {
  onAuthFailure = opts.onAuthFailure
}

/** `routerBasePath + path`, for `<img src>`, downloads and cast URLs. */
export function apiUrl(path: string): string {
  return routerBasePath + path
}

function isAbsolute(path: string): boolean {
  return path.startsWith('http:') || path.startsWith('https:')
}

function send(path: string, req: ApiRequest, token: string | null): Promise<Response> {
  const absolute = isAbsolute(path)
  const url = new URL(absolute ? path : apiUrl(path), window.location.href)
  for (const [key, value] of Object.entries(req.query ?? {})) {
    if (value !== undefined && value !== null) url.searchParams.append(key, String(value))
  }

  const headers = new Headers()
  if (!absolute && token) headers.set('Authorization', `Bearer ${token}`)
  let body: BodyInit | undefined
  if (req.body instanceof FormData || req.body instanceof Blob || req.body instanceof URLSearchParams) {
    body = req.body
  } else if (req.body !== undefined) {
    body = JSON.stringify(req.body)
    headers.set('Content-Type', 'application/json')
  }
  for (const [key, value] of Object.entries(req.headers ?? {})) headers.set(key, value)

  const signals = [req.signal, req.timeoutMs ? AbortSignal.timeout(req.timeoutMs) : undefined].filter((s): s is AbortSignal => !!s)
  const signal = signals.length > 1 ? AbortSignal.any(signals) : signals[0]
  return fetch(url, { method: req.method ?? 'GET', headers, body, signal, credentials: 'same-origin' })
}

async function readBody(res: Response, responseType: ApiRequest['responseType'] = 'json'): Promise<unknown> {
  if (responseType === 'blob') return res.blob()
  if (responseType === 'arraybuffer') return res.arrayBuffer()
  const text = await res.text()
  if (responseType === 'text') return text
  if (!text) return null
  return res.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text
}

async function toApiError(res: Response): Promise<ApiError> {
  return new ApiError(res, await readBody(res).catch(() => null))
}

function failAuth(): void {
  session.getState().clear()
  onAuthFailure()
}

/**
 * Single-flight `POST /auth/refresh` (the server's `refresh_token` cookie travels with the request).
 * On success stores and returns the new access token; on failure clears the session, calls `onAuthFailure` once and rethrows.
 */
export function refreshAccessToken(): Promise<string> {
  // Not `??=` with an IIFE: a synchronous throw would run `finally` before the assignment and leave a rejected promise stored.
  if (!refreshing) refreshing = doRefresh().finally(() => (refreshing = null))
  return refreshing
}

async function doRefresh(): Promise<string> {
  try {
    const res = await send('/auth/refresh', { method: 'POST' }, session.getState().accessToken)
    if (!res.ok) throw await toApiError(res)
    const data = (await readBody(res)) as { user?: { accessToken?: string } } | null
    const token = data?.user?.accessToken
    if (!token) throw new Error('No new access token received')
    session.getState().setAccessToken(token)
    return token
  } catch (error) {
    failAuth()
    throw error
  }
}

/**
 * The only way the app calls the server. Port of `legacy/client/plugins/axios.js`: a 401 waits for (or starts) the one
 * refresh and retries once with the new token; a retried request that gets 401 again rejects without another refresh.
 */
export async function apiFetch<T = unknown>(path: string, req: ApiRequest = {}): Promise<T> {
  const sentToken = session.getState().accessToken
  const res = await send(path, req, sentToken)
  if (res.ok) return (await readBody(res, req.responseType)) as T
  if (res.status !== 401 || isAbsolute(path)) throw await toApiError(res)

  if (path === '/auth/refresh' || path === '/login') {
    const error = await toApiError(res)
    failAuth()
    throw error
  }

  const current = session.getState().accessToken
  // The session was cleared meanwhile (a refresh already failed): no second refresh.
  if (sentToken && !current) throw await toApiError(res)
  // Sent with a token that has since been replaced (another request already refreshed): retry with the current one.
  const token = current && current !== sentToken ? current : await refreshAccessToken()
  const retried = await send(path, req, token)
  if (retried.ok) return (await readBody(retried, req.responseType)) as T
  throw await toApiError(retried)
}

type Shorthand = <T = unknown>(path: string, req?: ApiRequest) => Promise<T>
type BodyShorthand = <T = unknown>(path: string, body?: unknown, req?: ApiRequest) => Promise<T>

export const api: { get: Shorthand; delete: Shorthand; post: BodyShorthand; patch: BodyShorthand; put: BodyShorthand } = {
  get: (path, req) => apiFetch(path, { ...req, method: 'GET' }),
  delete: (path, req) => apiFetch(path, { ...req, method: 'DELETE' }),
  post: (path, body, req) => apiFetch(path, { ...req, method: 'POST', body }),
  patch: (path, body, req) => apiFetch(path, { ...req, method: 'PATCH', body }),
  put: (path, body, req) => apiFetch(path, { ...req, method: 'PUT', body })
}
