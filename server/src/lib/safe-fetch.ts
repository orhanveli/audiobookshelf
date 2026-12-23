import { promises as dns } from 'node:dns'
import http from 'node:http'
import https from 'node:https'
import net, { BlockList, isIP } from 'node:net'
import { pipeline, Readable } from 'node:stream'
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib'
import type { AppConfig } from '../config'

/** Legacy's message (ssrf-req-filter@1.1.0): `Call to <address> is blocked.` */
export class SsrfBlockedError extends Error {
  constructor(readonly address: string) {
    super(`Call to ${address} is blocked.`)
    this.name = 'SsrfBlockedError'
  }
}

// What ssrf-req-filter@1.1.0 refuses, but for NAT64: `ipaddr.js@1.9.1` `range()` other than 'unicast' (lib/ipaddr.js SpecialRanges).
// Two lists: BlockList reads an IPv4 address as IPv4-mapped IPv6 too, so the ::ffff:0:0/96 rule would swallow every IPv4 address.
const BLOCKED_V4 = new BlockList()
const BLOCKED_V6 = new BlockList()
for (const [network, prefix] of [
  ['0.0.0.0', 8], // unspecified
  ['255.255.255.255', 32], // broadcast
  ['224.0.0.0', 4], // multicast
  ['169.254.0.0', 16], // link local
  ['127.0.0.0', 8], // loopback
  ['100.64.0.0', 10], // carrier-grade NAT
  ['10.0.0.0', 8], ['172.16.0.0', 12], ['192.168.0.0', 16], // private
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['198.51.100.0', 24], ['203.0.113.0', 24], ['240.0.0.0', 4] // reserved
] as const) {
  BLOCKED_V4.addSubnet(network, prefix, 'ipv4')
  // rfc6052 (NAT64): the last 32 bits are the IPv4 address reached, so the IPv4 rules apply to them; legacy blocks the whole range (upstream #5288)
  BLOCKED_V6.addSubnet(`64:ff9b::${network}`, 96 + prefix, 'ipv6')
}
for (const [network, prefix] of [
  ['::', 128], // unspecified
  ['fe80::', 10], // link local
  ['ff00::', 8], // multicast
  ['::1', 128], // loopback
  ['fc00::', 7], // unique local
  ['::ffff:0:0', 96], // IPv4-mapped
  ['::ffff:0:0:0', 96], // rfc6145
  ['64:ff9b:1::', 48], // rfc8215, local-use NAT64: the gateway's operator decides where it leads; legacy lets it through
  ['2002::', 16], // 6to4
  ['2001::', 32], // teredo
  ['2001:db8::', 32] // reserved
] as const) BLOCKED_V6.addSubnet(network, prefix, 'ipv6')

/** Is `ip` outside the public unicast space? A string that is not an IP is allowed, as in legacy (only hostnames reach that case). */
export function isBlockedAddress(ip: string): boolean {
  const family = isIP(ip)
  if (!family) return false
  try {
    return family === 4 ? BLOCKED_V4.check(ip, 'ipv4') : BLOCKED_V6.check(ip, 'ipv6')
  } catch {
    return true // ipaddr.js fails to parse it: legacy blocks
  }
}

/**
 * A guarded redirect to the other protocol, with `stopOnProtocolChange`. Legacy hands axios the filter's agent for the first URL's
 * protocol as both `httpAgent` and `httpsAgent`, so such a hop fails (`ERR_INVALID_PROTOCOL`); `target` is the hop's URL.
 */
export class ProtocolChangeError extends Error {
  constructor(readonly target: URL) {
    super(`Redirect to ${target.href} changes protocol`)
    this.name = 'ProtocolChangeError'
  }
}

type Address = { address: string; family: number }
type Lookup = (hostname: string, options: { all: true }) => Promise<Address[]>

/** Test seams: the DNS resolver, the HTTP client and the address check (so a loopback test server can stand in for a public host). */
export interface SafeFetchHooks {
  lookup?: Lookup
  request?: typeof http.request
  isBlocked?: (ip: string) => boolean
}

const MAX_REDIRECTS = 21 // axios' default `maxRedirects` (follow-redirects: 21)
const REDIRECT_STATUSES = [301, 302, 303, 307, 308]

const toHeaders = (init: RequestInit): Record<string, string> => Object.fromEntries(new Headers(init.headers))

// How long one address may take to connect before the next is tried. The default (500 ms) gives up on a slow IPv4 connection
// and then fails on the IPv6 addresses (upstream #5827); this leaves room for one lost SYN (sent again after 1 s).
const CONNECT_ATTEMPT_MS = 2500

/** The first address of the other family moves up to second place (RFC 8305), so a network without that family costs one attempt. */
function interleave(addresses: Address[]): Address[] {
  const other = addresses.find((a) => a.family !== addresses[0]!.family)
  return other ? [addresses[0]!, other, ...addresses.slice(1).filter((a) => a !== other)] : addresses
}

/**
 * One request to addresses that have all been vetted: node's `http(s).request` with a `lookup` that answers them, so there is no second
 * resolution, and node tries them in order until one connects; `Host` and SNI stay the URL's. `agent: false`: a pooled connection
 * skips `lookup`, so it could lead to an address nobody vetted for this request.
 */
function request(url: URL, init: RequestInit, method: string, body: Uint8Array | null, addresses: Address[] | null, signal: AbortSignal | undefined, hooks: SafeFetchHooks): Promise<Response> {
  const client = hooks.request ?? (url.protocol === 'https:' ? https.request : http.request)
  const headers = toHeaders(init)
  if (body && !('content-length' in headers)) headers['content-length'] = String(body.length)
  return new Promise<Response>((resolve, reject) => {
    // answers node's own resolution with the vetted addresses, in the shape it asked for
    const pinned: net.LookupFunction | undefined = addresses
      ? (_host, options, callback) => (options.all ? (callback as (e: null, a: unknown) => void)(null, addresses) : callback(null, addresses[0]!.address, addresses[0]!.family))
      : undefined
    const connect = { agent: false, lookup: pinned, autoSelectFamily: true, autoSelectFamilyAttemptTimeout: CONNECT_ATTEMPT_MS }
    const req = client(
      url,
      { method, headers, signal, ...connect },
      (incoming) => {
        const encoding = String(incoming.headers['content-encoding'] ?? '').toLowerCase()
        const decoder = encoding === 'gzip' ? createGunzip() : encoding === 'deflate' ? createInflate() : encoding === 'br' ? createBrotliDecompress() : null
        const out = new Headers()
        for (const [name, value] of Object.entries(incoming.headers)) {
          if (decoder && (name === 'content-encoding' || name === 'content-length')) continue
          for (const v of Array.isArray(value) ? value : [value]) if (v !== undefined) out.append(name, v)
        }
        const status = incoming.statusCode ?? 200
        // pipeline, not pipe: an abort (idle timeout) or a socket error on `incoming` must destroy the decoder too, or a stalled compressed body never ends
        const stream = decoder ? pipeline(incoming, decoder, () => {}) : incoming
        const noBody = status === 204 || status === 304 || method === 'HEAD'
        if (noBody) incoming.resume()
        resolve(new Response(noBody ? null : (Readable.toWeb(stream) as unknown as ReadableStream), { status, statusText: incoming.statusMessage, headers: out }))
      }
    )
    req.on('error', (error) => {
      // every address failed: node's AggregateError has an empty message, and callers log or answer only that
      if (error instanceof AggregateError && !error.message) error.message = error.errors.map((e: Error) => e.message).join(', ')
      reject(error)
    })
    req.end(body)
  })
}

const MAX_TIMER_MS = 2 ** 31 - 1 // setTimeout fires at once past this

/**
 * axios' `timeout` is a socket idle timeout, not a deadline: it fires only after a quiet period. This is the same: a timer
 * armed at the start, re-armed on every response head and every body chunk, that aborts `signal` when it runs out. A body that
 * keeps arriving never times out, however long it takes. `timeoutMs` that is not a positive finite number means no timeout.
 */
function idleTimeout(timeoutMs: number | undefined, userSignal: AbortSignal | null | undefined) {
  const ms = typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.min(timeoutMs, MAX_TIMER_MS) : 0
  const controller = new AbortController()
  const onUserAbort = () => controller.abort(userSignal?.reason)
  if (userSignal?.aborted) onUserAbort()
  else userSignal?.addEventListener('abort', onUserAbort)
  let timer: ReturnType<typeof setTimeout> | undefined
  const stop = () => {
    clearTimeout(timer)
    userSignal?.removeEventListener('abort', onUserAbort)
  }
  const touch = () => {
    if (!ms) return
    clearTimeout(timer)
    timer = setTimeout(() => controller.abort(new DOMException('The operation timed out.', 'TimeoutError')), ms)
  }
  /** Hands the response over with its body counted as activity; the timer ends with the body (read to the end, failed or cancelled). */
  const watch = (response: Response): Response => {
    if (!response.body) return stop(), response
    const reader = response.body.getReader()
    const body = new ReadableStream<Uint8Array>({
      async pull(out) {
        try {
          const { done, value } = await reader.read()
          if (done) return stop(), out.close()
          touch()
          out.enqueue(value)
        } catch (error) {
          stop()
          // the node client reports its own error for a request it was told to abort; the caller should see why (TimeoutError)
          throw controller.signal.aborted ? controller.signal.reason : error
        }
      },
      cancel(reason) {
        stop()
        return reader.cancel(reason)
      }
    })
    return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers })
  }
  touch()
  return { signal: controller.signal, touch, stop, watch }
}

async function bodyBytes(body: RequestInit['body']): Promise<Uint8Array | null> {
  if (body === undefined || body === null) return null
  if (typeof body === 'string') return new TextEncoder().encode(body)
  if (body instanceof Uint8Array) return body
  if (body instanceof URLSearchParams) return new TextEncoder().encode(body.toString())
  return new Uint8Array(await new Response(body).arrayBuffer())
}

/**
 * Legacy's guarded outbound request (axios with `ssrf-req-filter`) for cover and author image downloads, podcast feeds and episodes.
 * The host is resolved here (all addresses); if any is private, loopback, link-local, unspecified, multicast or otherwise not public
 * unicast the call throws `SsrfBlockedError`, else the connection goes to one of those checked addresses, tried in order. Redirects are followed by hand
 * (up to 21, as axios) and every hop is checked again. `cfg` is `AppConfig['ssrf']`:
 * - `disabled` (DISABLE_SSRF_REQUEST_FILTER=1) and `whitelist` (the first URL's hostname is listed; legacy decides once per request, redirects
 *   included): plain `fetch`, no check.
 * - `expProxySupport` (EXP_PROXY_SUPPORT=1): no check, and only 301/302 are followed (legacy sets axios `maxRedirects: 0` and re-requests those two by hand).
 * `stopOnProtocolChange`: in guarded mode a redirect from http to https or back throws `ProtocolChangeError`, as legacy's filtered agent fails.
 * Plain `fetch` stays allowed only where legacy's call is unguarded; each such call site names the legacy file:line.
 */
export async function safeFetch(url: string | URL, init: RequestInit & { timeoutMs?: number; stopOnProtocolChange?: boolean }, cfg: AppConfig['ssrf'], hooks: SafeFetchHooks = {}): Promise<Response> {
  const { timeoutMs, stopOnProtocolChange, ...rest } = init
  const lookup: Lookup = hooks.lookup ?? ((hostname, options) => dns.lookup(hostname, options))
  const isBlocked = hooks.isBlocked ?? isBlockedAddress

  let current = new URL(url)
  const unguarded = cfg.disabled || cfg.expProxySupport || cfg.whitelist.includes(current.hostname)
  const followed = cfg.expProxySupport ? [301, 302] : REDIRECT_STATUSES
  let method = (rest.method ?? 'GET').toUpperCase()
  let body = await bodyBytes(rest.body)
  let headers = rest

  const idle = idleTimeout(timeoutMs, init.signal)
  const signal = idle.signal
  try {
    for (let redirects = 0; ; redirects++) {
      if (current.protocol !== 'http:' && current.protocol !== 'https:') throw new Error(`Unsupported protocol ${current.protocol}`)
      let response: Response
      if (unguarded) {
        response = await fetch(current, { ...headers, method, body: body ? new Blob([body as BlobPart]) : null, redirect: 'manual', signal })
      } else {
        const host = current.hostname.replace(/^\[|\]$/g, '')
        let addresses: Address[] | null = null
        if (isIP(host)) {
          if (isBlocked(host)) throw new SsrfBlockedError(host)
        } else {
          addresses = await lookup(host, { all: true })
          if (!addresses.length) throw new Error(`getaddrinfo ENOTFOUND ${host}`)
          const blocked = addresses.find((a) => isBlocked(a.address))
          if (blocked) throw new SsrfBlockedError(blocked.address)
          addresses = interleave(addresses)
        }
        response = await request(current, headers, method, body, addresses, signal, hooks)
      }

      idle.touch()
      const location = response.headers.get('location')
      if (!followed.includes(response.status) || !location) return idle.watch(response)
      if (redirects >= MAX_REDIRECTS) {
        await response.body?.cancel()
        throw new Error('Maximum number of redirects exceeded')
      }
      await response.body?.cancel()
      const next = new URL(location, current)
      if (stopOnProtocolChange && !unguarded && next.protocol !== current.protocol) throw new ProtocolChangeError(next)
      // follow-redirects drops credentials when the redirect leaves the host
      if (next.host !== current.host) headers = { ...headers, headers: Object.fromEntries([...new Headers(headers.headers)].filter(([name]) => name !== 'authorization' && name !== 'cookie')) }
      current = next
      // follow-redirects: 303, and 301/302 for POST, become a GET without a body
      if (response.status === 303 || ((response.status === 301 || response.status === 302) && method === 'POST')) {
        method = 'GET'
        body = null
        headers = { ...headers, headers: Object.fromEntries([...new Headers(headers.headers)].filter(([name]) => !name.startsWith('content-'))) }
      }
    }
  } catch (error) {
    idle.stop()
    throw error
  }
}

/**
 * axios-like guarded GET: throws `Error('Request failed with status code <n>')` for a non-2xx answer (body cancelled), and maps a
 * `ProtocolChangeError` to legacy's follow-redirects text (P2-R40). Always `stopOnProtocolChange`. `services/items/covers.ts#downloadImageFile` uses it too.
 */
export async function safeFetchOk(url: string, init: RequestInit & { timeoutMs?: number }, cfg: AppConfig['ssrf'], hooks?: SafeFetchHooks): Promise<Response> {
  let response: Response
  try {
    response = await safeFetch(url, { ...init, stopOnProtocolChange: true }, cfg, hooks)
  } catch (error) {
    // P2-R40: legacy's filter agent serves one protocol, so follow-redirects fails such a hop with Node's ERR_INVALID_PROTOCOL, no retry
    if (error instanceof ProtocolChangeError) {
      const expected = error.target.protocol === 'https:' ? 'http:' : 'https:'
      throw new Error(`Redirected request failed: Protocol "${error.target.protocol}" not supported. Expected "${expected}"`)
    }
    throw error
  }
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error(`Request failed with status code ${response.status}`)
  }
  return response
}
