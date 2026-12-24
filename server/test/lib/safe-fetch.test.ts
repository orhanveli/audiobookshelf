import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { EventEmitter } from 'node:events'
import type http from 'node:http'
import { createServer, type Server } from 'node:http'
import https from 'node:https'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { constants as zlibConstants, createBrotliCompress, createDeflate, createGzip, gzipSync } from 'node:zlib'
import type { AppConfig } from '../../src/config'
import { isBlockedAddress, ProtocolChangeError, safeFetch, safeFetchOk, SsrfBlockedError, type SafeFetchHooks } from '../../src/lib/safe-fetch'

// @ts-expect-error legacy CommonJS, no types
const ipaddr = (await import('../../../legacy/node_modules/ipaddr.js')).default as { isValid(ip: string): boolean; parse(ip: string): { range(): string } }

const GUARDED: AppConfig['ssrf'] = { disabled: false, whitelist: [], expProxySupport: false }
type Seen = { url: string; address?: string; method?: string; headers?: Record<string, unknown> }
type Address = { address: string; family: number }
type Canned = { status: number; headers?: Record<string, string>; body?: string }

/** A stand-in for http.request: records the vetted address node would connect to, answers canned responses in order. */
function fakeHttp(responses: Canned[], seen: Seen[]): typeof http.request {
  let i = 0
  return ((url: URL, options: http.RequestOptions, callback: (res: http.IncomingMessage) => void) => {
    const req = new EventEmitter() as EventEmitter & { end(body?: unknown): void }
    req.end = () => {
      const entry: Seen = { url: String(url), method: options.method, headers: options.headers as Record<string, unknown> }
      options.lookup?.(url.hostname, {}, (_err, address) => (entry.address = address as string))
      seen.push(entry)
      const canned = responses[Math.min(i++, responses.length - 1)]!
      const res = Object.assign(new PassThrough(), { statusCode: canned.status, statusMessage: '', headers: canned.headers ?? {} })
      callback(res as never)
      res.end(canned.body ?? '')
    }
    return req
  }) as never
}
const resolver = (table: Record<string, string[]>): NonNullable<SafeFetchHooks['lookup']> => async (host) => (table[host] ?? []).map((address) => ({ address, family: address.includes(':') ? 6 : 4 }))

describe('isBlockedAddress agrees with legacy ssrf-req-filter (ipaddr.js range() !== unicast)', () => {
  const legacyBlocked = (ip: string) => {
    if (!ipaddr.isValid(ip)) return false
    try {
      return ipaddr.parse(ip).range() !== 'unicast'
    } catch {
      return true
    }
  }
  const samples = [
    '0.0.0.0', '0.255.255.255', '1.0.0.0', '8.8.8.8', '1.1.1.1', '9.255.255.255', '10.0.0.1', '10.255.255.255', '11.0.0.0', '100.63.255.255', '100.64.0.0', '100.127.255.255', '100.128.0.0',
    '126.255.255.255', '127.0.0.1', '127.255.255.255', '128.0.0.0', '169.253.255.255', '169.254.0.0', '169.254.169.254', '169.255.0.0', '172.15.255.255', '172.16.0.0', '172.31.255.255', '172.32.0.0',
    '191.255.255.255', '192.0.0.1', '192.0.1.1', '192.0.2.1', '192.88.99.1', '192.167.255.255', '192.168.0.1', '192.169.0.0', '198.18.0.1', '198.51.100.1', '203.0.113.1', '223.255.255.255',
    '224.0.0.1', '239.255.255.255', '240.0.0.1', '255.255.255.254', '255.255.255.255',
    '::', '::1', '::2', 'fe80::1', 'febf::1', 'fec0::1', 'fc00::1', 'fd00::1', 'fdff::1', 'fe00::1', 'ff02::1', '::ffff:8.8.8.8', '::ffff:127.0.0.1', '::ffff:0:8.8.8.8', '2002::1',
    '2001::1', '2001:db8::1', '2001:db9::1', '2606:4700::1111', '2a00:1450:4001::', '2001:4860:4860::8888', '100::1', 'not an ip', 'example.com', ''
  ]
  test.each(samples)('%j', (ip) => expect(isBlockedAddress(ip)).toBe(legacyBlocked(ip)))

  // Upstream #5288: DNS64 writes a public IPv4 address as 64:ff9b::<address>; legacy refuses the whole range
  test.each(samples.filter((ip) => /^[\d.]+$/.test(ip)))('64:ff9b::%s is judged by the IPv4 address in it', (ip) => {
    expect(isBlockedAddress(`64:ff9b::${ip}`)).toBe(isBlockedAddress(ip))
    const [a, b, c, d] = ip.split('.').map(Number) as [number, number, number, number]
    const words = `${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`
    for (const written of [`64:ff9b::${words}`, `64:ff9b:0:0:0:0:${words}`, `0064:FF9B::${words}`]) expect([written, isBlockedAddress(written)]).toEqual([written, isBlockedAddress(ip)])
  })
  test.each(['64:ff9b:1::1', '64:ff9b:1::808:808', '64:ff9b:1:ffff:ffff:ffff:808:808'])('%s (local-use NAT64, RFC 8215) is blocked whatever is in it', (ip) => expect(isBlockedAddress(ip)).toBe(true))
})

describe('safeFetch with the filter on', () => {
  test.each(['http://10.0.0.1/', 'http://127.0.0.1/', 'http://169.254.169.254/latest/meta-data', 'http://[::1]/', 'http://[fd00::1]/', 'http://0.0.0.0:8080/', 'http://[::ffff:127.0.0.1]/', 'http://[64:ff9b::7f00:1]/', 'http://[64:ff9b::10.0.0.1]/', 'http://[64:ff9b:1::808:808]/'])('%s is blocked before any request', async (url) => {
    const seen: Seen[] = []
    const error = await safeFetch(url, {}, GUARDED, { request: fakeHttp([{ status: 200 }], seen) }).catch((e) => e)
    expect(error).toBeInstanceOf(SsrfBlockedError)
    expect(seen).toEqual([])
  })
  test('the message is the legacy one', async () => {
    const error = await safeFetch('http://127.0.0.1/', {}, GUARDED).catch((e) => e)
    expect(error.message).toBe('Call to 127.0.0.1 is blocked.')
  })
  test.each([
    ['a private address', { 'priv.test': ['10.0.0.1'] }],
    ['loopback via name', { 'priv.test': ['127.0.0.1'] }],
    ['IPv6 loopback via name', { 'priv.test': ['::1'] }],
    ['a public and a private address (any one blocks)', { 'priv.test': ['8.8.8.8', '10.0.0.1'] }],
    ['the private one first', { 'priv.test': ['192.168.1.1', '8.8.8.8'] }],
    ['a NAT64 address around a private one', { 'priv.test': ['8.8.8.8', '64:ff9b::a9fe:a9fe'] }]
  ])('a name resolving to %s is blocked', async (_name, table) => {
    const seen: Seen[] = []
    const error = await safeFetch('http://priv.test/x', {}, GUARDED, { lookup: resolver(table), request: fakeHttp([{ status: 200 }], seen) }).catch((e) => e)
    expect(error).toBeInstanceOf(SsrfBlockedError)
    expect(seen).toEqual([])
  })
  test('a public address: the request goes to exactly that address, Host stays the name, one resolution', async () => {
    const seen: Seen[] = []
    let lookups = 0
    const lookup = resolver({ 'pub.test': ['8.8.8.8'] })
    const res = await safeFetch('http://pub.test:8080/feed.xml', { headers: { 'user-agent': 'abs' } }, GUARDED, {
      lookup: (h, o) => (lookups++, lookup(h, o)),
      request: fakeHttp([{ status: 200, body: 'ok' }], seen)
    })
    expect([res.status, await res.text()]).toEqual([200, 'ok'])
    expect(seen).toEqual([{ url: 'http://pub.test:8080/feed.xml', address: '8.8.8.8', method: 'GET', headers: { 'user-agent': 'abs' } }])
    expect(lookups).toBe(1)
  })
  // Upstream #5827, #5431: only the first address was tried
  test('every checked address goes to the client, the second family right after the first address, with time for a slow connect', async () => {
    const offered: Address[][] = []
    let options: http.RequestOptions & { autoSelectFamilyAttemptTimeout?: number } = {}
    const respond = fakeHttp([{ status: 200 }], [])
    const request = ((url: URL, o: http.RequestOptions, cb: never) => {
      options = o
      o.lookup!(url.hostname, { all: true }, ((_e: null, list: Address[]) => offered.push(list)) as never)
      return respond(url, o, cb)
    }) as never
    const addresses = ['2606:4700::1', '2606:4700::2', '2606:4700::3', '8.8.8.8', '1.1.1.1']
    await safeFetch('http://pub.test/', {}, GUARDED, { lookup: resolver({ 'pub.test': addresses }), request })
    expect(offered.map((list) => list.map((a) => a.address))).toEqual([['2606:4700::1', '8.8.8.8', '2606:4700::2', '2606:4700::3', '1.1.1.1']])
    expect(options.autoSelectFamilyAttemptTimeout).toBe(2500)
  })
  test('a name without any address is an error, never a second resolution by the client', async () => {
    const seen: Seen[] = []
    const error = await safeFetch('http://none.test/', {}, GUARDED, { lookup: resolver({}), request: fakeHttp([{ status: 200 }], seen) }).catch((e) => e)
    expect([error.message, seen]).toEqual(['getaddrinfo ENOTFOUND none.test', []])
  })
  test('a redirect to http://127.0.0.1/ is blocked on that hop', async () => {
    const seen: Seen[] = []
    const error = await safeFetch('http://pub.test/', {}, GUARDED, { lookup: resolver({ 'pub.test': ['8.8.8.8'] }), request: fakeHttp([{ status: 302, headers: { location: 'http://127.0.0.1/' } }], seen) }).catch((e) => e)
    expect(error).toBeInstanceOf(SsrfBlockedError)
    expect(seen).toHaveLength(1)
  })
  test('a redirect to a name that resolves to a private address is blocked; a relative redirect to a public one is followed', async () => {
    const seen: Seen[] = []
    const lookup = resolver({ 'pub.test': ['8.8.8.8'], 'other.test': ['1.1.1.1'], 'evil.test': ['192.168.0.9'] })
    const ok = await safeFetch('http://pub.test/a', {}, GUARDED, { lookup, request: fakeHttp([{ status: 301, headers: { location: '/b' } }, { status: 302, headers: { location: 'http://other.test/c' } }, { status: 200, body: 'end' }], seen) })
    expect(await ok.text()).toBe('end')
    expect(seen.map((s) => [s.url, s.address])).toEqual([['http://pub.test/a', '8.8.8.8'], ['http://pub.test/b', '8.8.8.8'], ['http://other.test/c', '1.1.1.1']])
    const blocked = await safeFetch('http://pub.test/a', {}, GUARDED, { lookup, request: fakeHttp([{ status: 302, headers: { location: 'http://evil.test/' } }], []) }).catch((e) => e)
    expect(blocked).toBeInstanceOf(SsrfBlockedError)
  })
  test('21 redirects are followed, the 22nd is an error (axios maxRedirects 21)', async () => {
    const lookup = resolver({ 'pub.test': ['8.8.8.8'] })
    const loop: Canned = { status: 302, headers: { location: '/again' } }
    const seen: Seen[] = []
    const error = await safeFetch('http://pub.test/', {}, GUARDED, { lookup, request: fakeHttp([loop], seen) }).catch((e) => e)
    expect(error.message).toBe('Maximum number of redirects exceeded')
    expect(seen).toHaveLength(22)
  })
  test('a 303 after POST becomes a GET without the body; credentials do not follow a redirect to another host', async () => {
    const seen: Seen[] = []
    const lookup = resolver({ 'pub.test': ['8.8.8.8'], 'other.test': ['1.1.1.1'] })
    await safeFetch('http://pub.test/', { method: 'POST', body: 'x=1', headers: { authorization: 'Bearer t', 'content-type': 'text/plain' } }, GUARDED, {
      lookup,
      request: fakeHttp([{ status: 303, headers: { location: 'http://other.test/' } }, { status: 200 }], seen)
    })
    expect(seen.map((s) => [s.method, s.headers])).toEqual([
      ['POST', { authorization: 'Bearer t', 'content-type': 'text/plain', 'content-length': '3' }],
      ['GET', {}]
    ])
  })
  test('credentials do not follow a redirect to the other protocol on the same host', async () => {
    const seen: Seen[] = []
    await safeFetch('https://pub.test/', { headers: { authorization: 'Bearer t', cookie: 'a=b', 'user-agent': 'abs' } }, GUARDED, {
      lookup: resolver({ 'pub.test': ['8.8.8.8'] }),
      request: fakeHttp([{ status: 302, headers: { location: 'http://pub.test/' } }, { status: 200 }], seen)
    })
    expect(seen[1]!.headers).toEqual({ 'user-agent': 'abs' })
  })
  test('stopOnProtocolChange: a redirect to the other protocol throws with the target, same-protocol hops are followed; off, it is followed', async () => {
    const lookup = resolver({ 'pub.test': ['8.8.8.8'] })
    const hops = (location: string): Canned[] => [{ status: 301, headers: { location: '/b' } }, { status: 302, headers: { location } }, { status: 200, body: 'end' }]
    for (const [from, to] of [['http://pub.test/a', 'https://pub.test/c'], ['https://pub.test/a', 'http://pub.test/c']] as const) {
      const seen: Seen[] = []
      const error = await safeFetch(from, { stopOnProtocolChange: true }, GUARDED, { lookup, request: fakeHttp(hops(to), seen) }).catch((e) => e)
      expect(error).toBeInstanceOf(ProtocolChangeError)
      expect(String(error.target)).toBe(to)
      expect(seen).toHaveLength(2)
    }
    const seen: Seen[] = []
    const res = await safeFetch('http://pub.test/a', {}, GUARDED, { lookup, request: fakeHttp(hops('https://pub.test/c'), seen) })
    expect([await res.text(), seen.map((s) => s.url)]).toEqual(['end', ['http://pub.test/a', 'http://pub.test/b', 'https://pub.test/c']])
  })
  test('only http and https', async () => {
    expect(await safeFetch('file:///etc/passwd', {}, GUARDED).catch((e) => e.message)).toBe('Unsupported protocol file:')
  })
  test('timeoutMs aborts', async () => {
    const slow = (_url: URL, _options: http.RequestOptions, _cb: unknown) => Object.assign(new EventEmitter(), { end() {} })
    const start = Date.now()
    const error = await safeFetch('http://8.8.8.8/', { timeoutMs: 50 }, GUARDED, { request: ((url: URL, options: http.RequestOptions) => {
      const req = slow(url, options, null)
      options.signal?.addEventListener('abort', () => req.emit('error', new Error('aborted')))
      return req
    }) as never }).catch((e) => e)
    expect(error.message).toBe('aborted')
    expect(Date.now() - start).toBeLessThan(2000)
  })
})

// The real node client path, against a local server standing in for a public host (the address check is stubbed to allow loopback).
describe('safeFetch connecting for real', () => {
  let server: Server
  let port: number
  const seenHosts: string[] = []
  beforeAll(async () => {
    server = createServer((req, res) => {
      seenHosts.push(req.headers.host!)
      if (req.url === '/gzip') return void res.writeHead(200, { 'content-encoding': 'gzip', 'content-type': 'text/plain' }).end(gzipSync('zipped body'))
      if (req.url === '/redirect') return void res.writeHead(303, { location: '/final' }).end()
      if (req.url === '/final') return void res.writeHead(200).end(`final ${req.method}`)
      let body = ''
      req.on('data', (d) => (body += d))
      req.on('end', () => res.writeHead(200, { 'x-method': req.method!, 'set-cookie': ['a=1', 'b=2'] }).end(body))
    }).listen(0, '127.0.0.1')
    await new Promise((resolve) => server.once('listening', resolve))
    port = (server.address() as { port: number }).port
  })
  afterAll(() => void server.close())
  const hooks = (): SafeFetchHooks => ({ lookup: resolver({ 'pub.test': ['127.0.0.1'] }), isBlocked: () => false })

  test('connects to the vetted address with the name as Host, sends a body, repeats set-cookie', async () => {
    const res = await safeFetch(`http://pub.test:${port}/echo`, { method: 'POST', body: 'hello', headers: { 'content-type': 'text/plain' } }, GUARDED, hooks())
    expect([res.status, res.headers.get('x-method'), await res.text()]).toEqual([200, 'POST', 'hello'])
    expect(res.headers.getSetCookie()).toEqual(['a=1', 'b=2'])
    expect(seenHosts.at(-1)).toBe(`pub.test:${port}`)
  })
  test('an address that refuses the connection is skipped for the next checked one; the request is sent once', async () => {
    const before = seenHosts.length
    const res = await safeFetch(`http://two.test:${port}/echo`, { method: 'POST', body: 'hello' }, GUARDED, { ...hooks(), lookup: resolver({ 'two.test': ['::1', '127.0.0.1'] }) })
    expect([await res.text(), seenHosts.length - before]).toEqual(['hello', 1])
  })
  test('when every address fails the error names them all and keeps its code (node leaves the message empty)', async () => {
    const error = await safeFetch('http://two.test:9/', {}, GUARDED, { ...hooks(), lookup: resolver({ 'two.test': ['127.0.0.1', '::1'] }) }).catch((e) => e)
    expect([error.message, error.code]).toEqual(['connect ECONNREFUSED 127.0.0.1:9, connect ECONNREFUSED ::1:9', 'ECONNREFUSED'])
  })
  test('no connection is reused: each request goes to an address checked for it', async () => {
    const get = (address: string) => safeFetch(`http://pub.test:${port}/final`, {}, GUARDED, { ...hooks(), lookup: resolver({ 'pub.test': [address] }) })
    expect(await (await get('127.0.0.1')).text()).toBe('final GET')
    expect((await get('::1').catch((e) => e)).code).toBe('ECONNREFUSED')
  })
  test('decodes a gzip body (axios does)', async () => {
    const res = await safeFetch(`http://pub.test:${port}/gzip`, {}, GUARDED, hooks())
    expect([await res.text(), res.headers.get('content-encoding')]).toEqual(['zipped body', null])
  })
  test('follows a redirect', async () => {
    expect(await (await safeFetch(`http://pub.test:${port}/redirect`, { method: 'POST', body: 'x' }, GUARDED, hooks())).text()).toBe('final GET')
  })
  test('HEAD has no body', async () => {
    const res = await safeFetch(`http://pub.test:${port}/echo`, { method: 'HEAD' }, GUARDED, hooks())
    expect([res.status, await res.text()]).toEqual([200, ''])
  })
})

// axios `timeout` is an idle timeout: a body that keeps arriving completes however long it takes, one that goes quiet is cut.
describe('safeFetch timeoutMs is an idle timeout', () => {
  let server: Server
  let port: number
  beforeAll(async () => {
    server = createServer((req, res) => {
      const chunks = req.url === '/steady' ? 15 : 2
      const gap = req.url === '/steady' ? 100 : 400
      res.writeHead(200)
      let sent = 0
      const send = () => {
        if (res.destroyed) return
        if (sent === chunks) return void res.end()
        res.write(`chunk${sent++};`)
        if (req.url === '/quiet' && sent === 2) return // goes quiet for good after two chunks
        setTimeout(send, gap)
      }
      if (req.url === '/hang') return // never answers
      send()
    }).listen(0, '127.0.0.1')
    await new Promise((resolve) => server.once('listening', resolve))
    port = (server.address() as { port: number }).port
  })
  afterAll(() => void server.close(() => {}))

  const guarded = (path: string, timeoutMs: number | undefined) =>
    safeFetch(`http://pub.test:${port}${path}`, { timeoutMs }, GUARDED, { lookup: resolver({ 'pub.test': ['127.0.0.1'] }), isBlocked: () => false })
  const unguarded = (path: string, timeoutMs: number | undefined) => safeFetch(`http://127.0.0.1:${port}${path}`, { timeoutMs }, { ...GUARDED, disabled: true })

  for (const [name, get] of [['guarded', guarded], ['unguarded', unguarded]] as const) {
    test(`${name}: a body streaming for 1.5 s with gaps of 100 ms completes with timeoutMs 500`, async () => {
      const start = Date.now()
      const res = await get('/steady', 500)
      expect((await res.text()).split(';').length).toBe(16)
      expect(Date.now() - start).toBeGreaterThan(1000) // longer than timeoutMs: it is not a deadline
    })
    test(`${name}: a body that goes quiet for longer than timeoutMs is aborted mid-body`, async () => {
      const res = await get('/quiet', 300)
      expect(res.status).toBe(200)
      const error = await res.text().then(() => null, (e) => e)
      expect(error?.name).toBe('TimeoutError')
    })
    test(`${name}: a server that never answers is aborted after timeoutMs`, async () => {
      const start = Date.now()
      const error = await get('/hang', 200).catch((e) => e)
      expect(error).toBeTruthy()
      expect(Date.now() - start).toBeLessThan(3000)
    })
    test.each([0, -1, NaN, undefined])(`${name}: timeoutMs %p means no timeout instead of throwing or aborting at once`, async (timeoutMs) => {
      const res = await get('/steady', timeoutMs as number | undefined)
      expect((await res.text()).split(';').length).toBe(16)
    })
  }
})

// A compressed body goes through a decoder; an abort of the request must reach it, or a stalled gzip/deflate/br body hangs for good.
describe('safeFetch: a compressed body that goes quiet mid-stream is aborted (guarded path)', () => {
  let server: Server
  let port: number
  beforeAll(async () => {
    server = createServer((req, res) => {
      const [encoding, make] = {
        '/gzip': ['gzip', () => createGzip()],
        '/deflate': ['deflate', () => createDeflate()],
        '/br': ['br', () => createBrotliCompress()]
      }[req.url!] as [string, () => ReturnType<typeof createGzip>]
      const compressor = make()
      res.writeHead(200, { 'content-encoding': encoding })
      compressor.pipe(res)
      compressor.write('first block;')
      // flush so the client can decode what was sent, then go quiet without ending the stream
      ;(compressor as ReturnType<typeof createGzip>).flush(encoding === 'br' ? zlibConstants.BROTLI_OPERATION_FLUSH : zlibConstants.Z_SYNC_FLUSH)
      res.on('close', () => compressor.destroy())
    }).listen(0, '127.0.0.1')
    await new Promise((resolve) => server.once('listening', resolve))
    port = (server.address() as { port: number }).port
  })
  afterAll(() => void server.close(() => {}))

  test.each(['/gzip', '/deflate', '/br'])('%s: the first block is readable, then the stall is a TimeoutError', async (path) => {
    const start = Date.now()
    const res = await safeFetch(`http://pub.test:${port}${path}`, { timeoutMs: 300 }, GUARDED, { lookup: resolver({ 'pub.test': ['127.0.0.1'] }), isBlocked: () => false })
    expect(res.headers.get('content-encoding')).toBeNull() // decoded
    const reader = res.body!.getReader()
    expect(new TextDecoder().decode((await reader.read()).value)).toBe('first block;')
    const error = await Promise.race([
      reader.read().then(() => new Error('read finished'), (e) => e),
      new Promise((resolve) => setTimeout(() => resolve(new Error('hung')), 3000))
    ])
    expect((error as Error).message).not.toBe('hung')
    expect((error as Error).message).not.toBe('read finished')
    expect((error as Error).name).toBe('TimeoutError')
    expect(Date.now() - start).toBeLessThan(2500)
  })
})

// https through the pinned lookup: the connection goes to the vetted address, but the TLS handshake must still be for the URL's name.
// The server holds two certificates and picks one by the SNI the client sends; the one served without a matching SNI is for another
// name, so a client that dropped the hostname (connecting to the bare IP) would fail certificate verification.
describe('safeFetch over https keeps the hostname as SNI (pinned lookup)', () => {
  let dir: string
  let server: ReturnType<typeof Bun.serve>
  let ca: string
  const makeCert = (name: string) => {
    const result = Bun.spawnSync(['openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', `/CN=${name}`, '-addext', `subjectAltName=DNS:${name}`, '-keyout', join(dir, `${name}.key`), '-out', join(dir, `${name}.crt`)])
    if (result.exitCode !== 0) throw new Error(`openssl failed: ${result.stderr}`)
    return { key: Bun.file(join(dir, `${name}.key`)), cert: Bun.file(join(dir, `${name}.crt`)), serverName: name }
  }
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'abs-sni-'))
    const fallback = makeCert('other.test') // first entry: served when the SNI matches nothing
    const pub = makeCert('pub.test')
    ca = readFileSync(join(dir, 'pub.test.crt'), 'utf8')
    server = Bun.serve({ port: 0, hostname: '127.0.0.1', tls: [fallback, pub], fetch: (req) => new Response(`hello ${req.headers.get('host')}`) })
  })
  afterAll(() => {
    void server.stop(true)
    rmSync(dir, { recursive: true, force: true })
  })

  // trust only the pub.test certificate; verification stays on
  const request = ((url: URL, options: https.RequestOptions, cb: never) => https.request(url, { ...options, ca }, cb)) as never

  test('connects to the vetted address and the handshake is for pub.test (SNI sent, certificate verified for that name)', async () => {
    const res = await safeFetch(`https://pub.test:${server.port}/`, {}, GUARDED, { lookup: resolver({ 'pub.test': ['127.0.0.1'] }), isBlocked: () => false, request })
    expect([res.status, await res.text()]).toEqual([200, `hello pub.test:${server.port}`])
  })
  test('control: a name the server has no certificate for gets the fallback certificate and fails verification', async () => {
    const error = await safeFetch(`https://nomatch.test:${server.port}/`, {}, GUARDED, { lookup: resolver({ 'nomatch.test': ['127.0.0.1'] }), isBlocked: () => false, request }).catch((e) => e)
    expect(error).toBeInstanceOf(Error)
  })
})

describe('safeFetch with the filter off', () => {
  let server: Server
  let port: number
  beforeAll(async () => {
    server = createServer((req, res) => {
      if (req.url === '/302') return void res.writeHead(302, { location: '/ok' }).end()
      if (req.url === '/307') return void res.writeHead(307, { location: '/ok' }).end()
      if (req.url === '/to-https') return void res.writeHead(302, { location: `https://localhost:${port}/ok` }).end()
      res.writeHead(200).end('reached')
    }).listen(0, '127.0.0.1')
    await new Promise((resolve) => server.once('listening', resolve))
    port = (server.address() as { port: number }).port
  })
  afterAll(() => void server.close())

  test('a whitelisted hostname is allowed (and its redirects: legacy decides once per request)', async () => {
    const cfg = { ...GUARDED, whitelist: ['localhost'] }
    expect(await (await safeFetch(`http://localhost:${port}/`, {}, cfg)).text()).toBe('reached')
    expect(await (await safeFetch(`http://localhost:${port}/302`, {}, cfg)).text()).toBe('reached')
  })
  test('a hostname that is not whitelisted is still blocked', async () => {
    const error = await safeFetch(`http://127.0.0.1:${port}/`, {}, { ...GUARDED, whitelist: ['localhost'] }).catch((e) => e)
    expect(error).toBeInstanceOf(SsrfBlockedError)
  })
  test('stopOnProtocolChange only applies in guarded mode (legacy passes no agent when the filter is off)', async () => {
    // the https hop is attempted (and fails the TLS handshake against this plain http server), not refused before it
    const error = await safeFetch(`http://localhost:${port}/to-https`, { stopOnProtocolChange: true }, { ...GUARDED, whitelist: ['localhost'] }).catch((e) => e)
    expect(error).toBeInstanceOf(Error)
    expect(error).not.toBeInstanceOf(ProtocolChangeError)
  })
  test('disabled allows everything', async () => {
    expect(await (await safeFetch(`http://127.0.0.1:${port}/307`, {}, { ...GUARDED, disabled: true })).text()).toBe('reached')
  })
  test('expProxySupport follows a 302 by hand but returns a 307 as is', async () => {
    const cfg = { disabled: true, whitelist: [], expProxySupport: true }
    expect(await (await safeFetch(`http://127.0.0.1:${port}/302`, {}, cfg)).text()).toBe('reached')
    const res = await safeFetch(`http://127.0.0.1:${port}/307`, {}, cfg)
    expect([res.status, res.headers.get('location')]).toEqual([307, '/ok'])
  })
})

describe('safeFetchOk', () => {
  test('safeFetchOk throws axios\'s status text; a redirect to the other protocol is followed and its address checked (upstream #5230)', async () => {
    const lookup = resolver({ 'pub.test': ['8.8.8.8'], 'priv.test': ['10.0.0.1'] })
    const seen: Seen[] = []
    const notFound = await safeFetchOk('http://pub.test/a', {}, GUARDED, { lookup, request: fakeHttp([{ status: 404, body: 'nope' }], seen) }).catch((e) => e)
    expect(notFound.message).toBe('Request failed with status code 404')
    for (const [from, to] of [['http', 'https'], ['https', 'http']]) {
      const hops: Seen[] = []
      const followed = await safeFetchOk(`${from}://pub.test/a`, {}, GUARDED, { lookup, request: fakeHttp([{ status: 302, headers: { location: `${to}://pub.test/b` } }, { status: 200, body: 'end' }], hops) })
      expect([await followed.text(), hops.map((s) => s.url)]).toEqual(['end', [`${from}://pub.test/a`, `${to}://pub.test/b`]])
      const blocked = await safeFetchOk(`${from}://pub.test/a`, {}, GUARDED, { lookup, request: fakeHttp([{ status: 302, headers: { location: `${to}://priv.test/b` } }], hops) }).catch((e) => e)
      expect(blocked).toBeInstanceOf(SsrfBlockedError)
      expect(hops).toHaveLength(3)
    }
    const ok = await safeFetchOk('http://pub.test/a', {}, GUARDED, { lookup, request: fakeHttp([{ status: 200, body: 'fine' }], seen) })
    expect([ok.status, await ok.text()]).toEqual([200, 'fine'])
  })
})

test('an abort or the timeout ends the wait for a name lookup, and the address that arrives later is never connected to', async () => {
  for (const init of [{ timeoutMs: 50 }, { signal: AbortSignal.timeout(50) }]) {
    const answer = Promise.withResolvers<Address[]>()
    const seen: Seen[] = []
    const begin = performance.now()
    const result = safeFetch('http://pub.test/', init, GUARDED, { lookup: () => answer.promise, request: fakeHttp([{ status: 200 }], seen) }).catch((e) => e)
    setTimeout(() => answer.resolve([{ address: '8.8.8.8', family: 4 }]), 400)
    expect((await result).name).toBe('TimeoutError')
    expect(performance.now() - begin).toBeLessThan(300)
    await Bun.sleep(400)
    expect(seen).toEqual([])
  }
})
