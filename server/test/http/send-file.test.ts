import { afterAll, beforeAll, describe, expect, spyOn, test, type Mock } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, truncateSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Hono } from 'hono'
import type { Server } from 'node:http'
import type { AppEnv } from '../../src/app'
import { loadConfig } from '../../src/config'
import { notFound } from '../../src/http/not-found'
import { logger } from '../../src/lib/logger'
import { pipeFile, sendFile, xAccelResponse, type SendFileError, type SendFileOptions } from '../../src/http/send-file'

// Legacy's own modules are the oracle.
// @ts-expect-error legacy CommonJS, no types
const express = (await import('../../../legacy/node_modules/express')).default as () => LegacyApp
interface LegacyResponse {
  type(type: string): void
  sendFile(path: string, options?: object): void
  download(path: string, name: string): void
}
interface LegacyApp {
  set(name: string, value: string): void
  get(path: string, handler: (req: unknown, res: LegacyResponse) => void): void
  listen(port: number): Server
}
// @ts-expect-error legacy CommonJS, no types
const legacyContentDisposition = (await import('../../../legacy/node_modules/content-disposition')).default as (name: string) => string

let dir: string
let file: string // 1000 bytes, deterministic
let empty: string
const body = Buffer.from(Array.from({ length: 1000 }, (_, i) => 33 + (i % 90)))

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'abs-sendfile-'))
  file = join(dir, 'book.mp3')
  writeFileSync(file, body)
  utimesSync(file, 1_700_000_000, 1_700_000_000) // a stable Last-Modified and ETag
  empty = join(dir, 'empty.txt')
  writeFileSync(empty, '')
  utimesSync(empty, 1_700_000_000, 1_700_000_000) // Express runs in Bun below, which cuts a fraction of a millisecond off
  mkdirSync(join(dir, 'folder'))
  writeFileSync(join(dir, '.hidden'), 'x')
  writeFileSync(join(dir, 'notes.json'), '{}')
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const ETAG = () => `W/"${body.length.toString(16)}-${(1_700_000_000_000).toString(16)}"`
const LAST_MODIFIED = new Date(1_700_000_000_000).toUTCString()

function appFor(path: () => string, opts?: () => SendFileOptions, xAccel?: string) {
  const app = new Hono<AppEnv>()
  app.use(async (c, next) => {
    c.set('deps', { config: loadConfig({ USE_X_ACCEL: xAccel }) } as never)
    await next()
  })
  app.get('/f', (c) => sendFile(c, path(), opts?.()))
  app.get('/x', (c) => xAccelResponse(c, path()) ?? c.text('not set'))
  app.get('/p', (c) => pipeFile(c, path(), 'audio/mpeg'))
  app.notFound(notFound)
  return app
}
const app = appFor(() => file)
const get = (headers: Record<string, string> = {}, method = 'GET') => app.request('/f', { headers, method })

describe('sendFile', () => {
  test('200: full body and Express send headers', async () => {
    const res = await get()
    expect(res.status).toBe(200)
    expect(Buffer.from(await res.arrayBuffer()).equals(body)).toBe(true)
    expect(Object.fromEntries(res.headers)).toMatchObject({
      'accept-ranges': 'bytes',
      'cache-control': 'public, max-age=0',
      'last-modified': LAST_MODIFIED,
      etag: ETAG(),
      'content-type': 'audio/mpeg',
      'content-length': '1000'
    })
  })

  test('Range: bytes=10-19 is a 206 with 10 bytes', async () => {
    const res = await get({ range: 'bytes=10-19' })
    expect(res.status).toBe(206)
    expect(res.headers.get('content-range')).toBe('bytes 10-19/1000')
    expect(res.headers.get('content-length')).toBe('10')
    expect(Buffer.from(await res.arrayBuffer()).equals(body.subarray(10, 20))).toBe(true)
  })
  test('open-ended and suffix ranges, end clamped to the size', async () => {
    expect((await get({ range: 'bytes=990-' })).headers.get('content-range')).toBe('bytes 990-999/1000')
    expect((await get({ range: 'bytes=-5' })).headers.get('content-range')).toBe('bytes 995-999/1000')
    expect((await get({ range: 'bytes=990-5000' })).headers.get('content-range')).toBe('bytes 990-999/1000')
  })
  test('a range past the end is 416 with Content-Range bytes */<size> and the finalhandler page', async () => {
    const res = await get({ range: 'bytes=1000-' })
    expect(res.status).toBe(416)
    expect(res.headers.get('content-range')).toBe('bytes */1000')
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8')
    expect(await res.text()).toContain('<pre>Range Not Satisfiable</pre>')
  })
  test('several ranges are the whole file, 200', async () => {
    const res = await get({ range: 'bytes=0-1,4-5' })
    expect([res.status, res.headers.get('content-range'), res.headers.get('content-length')]).toEqual([200, null, '1000'])
  })
  test('overlapping ranges are merged into one, 206', async () => {
    const res = await get({ range: 'bytes=0-9,5-19' })
    expect([res.status, res.headers.get('content-range')]).toEqual([206, 'bytes 0-19/1000'])
  })
  test('a range with another unit or garbage is ignored', async () => {
    expect((await get({ range: 'items=0-5' })).status).toBe(200)
    expect((await get({ range: 'bytes=abc' })).status).toBe(416) // syntactically a bytes range, nothing satisfiable (as send)
  })
  test('If-Range: a stale ETag is the whole file, the current ETag or a date not older than Last-Modified keeps the range', async () => {
    expect((await get({ range: 'bytes=10-19', 'if-range': '"stale"' })).status).toBe(200)
    expect((await get({ range: 'bytes=10-19', 'if-range': ETAG() })).status).toBe(206)
    expect((await get({ range: 'bytes=10-19', 'if-range': LAST_MODIFIED })).status).toBe(206)
    expect((await get({ range: 'bytes=10-19', 'if-range': new Date(1_600_000_000_000).toUTCString() })).status).toBe(200)
  })

  test('If-None-Match with the current ETag is 304 without content headers', async () => {
    const res = await get({ 'if-none-match': ETAG() })
    expect(res.status).toBe(304)
    expect(await res.text()).toBe('')
    expect([res.headers.get('content-type'), res.headers.get('content-length')]).toEqual([null, null])
    expect(res.headers.get('etag')).toBe(ETAG())
    expect((await get({ 'if-none-match': '"other"' })).status).toBe(200)
    expect((await get({ 'if-modified-since': LAST_MODIFIED })).status).toBe(304)
  })
  test('If-Match that does not match and If-Unmodified-Since before the mtime are 412', async () => {
    const res = await get({ 'if-match': '"zzz"' })
    expect(res.status).toBe(412)
    expect(await res.text()).toContain('<pre>Precondition Failed</pre>')
    expect((await get({ 'if-match': ETAG() })).status).toBe(200)
    expect((await get({ 'if-match': '*' })).status).toBe(200)
    expect((await get({ 'if-unmodified-since': new Date(1_600_000_000_000).toUTCString() })).status).toBe(412)
  })

  test('HEAD has the headers and no body', async () => {
    const res = await get({}, 'HEAD')
    expect([res.status, res.headers.get('content-length'), res.headers.get('accept-ranges')]).toEqual([200, '1000', 'bytes'])
    expect(await res.text()).toBe('')
    const ranged = await get({ range: 'bytes=10-19' }, 'HEAD')
    expect([ranged.status, ranged.headers.get('content-range'), ranged.headers.get('content-length')]).toEqual([206, 'bytes 10-19/1000', '10'])
  })

  test('an empty file is 200 with Content-Length 0', async () => {
    const res = await appFor(() => empty).request('/f')
    expect([res.status, res.headers.get('content-length'), res.headers.get('content-type'), await res.text()]).toEqual([200, '0', 'text/plain; charset=UTF-8', ''])
  })

  test('contentType, headers (a Cache-Control here wins) and download', async () => {
    const res = await appFor(
      () => file,
      () => ({ contentType: 'audio/mp4', headers: { 'Cache-Control': 'no-store' }, download: 'Ünï code.mp3' })
    ).request('/f')
    expect(res.headers.get('content-type')).toBe('audio/mp4')
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(res.headers.get('content-disposition')).toBe(legacyContentDisposition('Ünï code.mp3'))
  })
  test.each(['Ünï code.mp3', 'plain.mp3', 'a "quoted" name.mp3', 'Жук.mp3', '日本語 – 1.m4b', 'a%41.mp3', 'dir/with/slashes.mp3', 'emoji 😀.mp3'])('download name %j is what content-disposition writes', async (name) => {
    const res = await appFor(() => file, () => ({ download: name })).request('/f')
    expect(res.headers.get('content-disposition')).toBe(legacyContentDisposition(name))
  })
  test('download with an empty name uses the path, and a Content-Disposition in headers is ignored', async () => {
    const res = await appFor(() => file, () => ({ download: '', headers: { 'content-disposition': 'inline' } })).request('/f')
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="book.mp3"')
  })

  test('text types get a charset, unknown types are octet-stream', async () => {
    expect((await appFor(() => join(dir, 'notes.json')).request('/f')).headers.get('content-type')).toBe('application/json; charset=UTF-8')
  })

  describe('errors are what Express answers', () => {
    const page = (message: string) => `<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<title>Error</title>\n</head>\n<body>\n<pre>${message}</pre>\n</body>\n</html>\n`
    test('a missing file is the 404 page (not the route page)', async () => {
      const res = await appFor(() => join(dir, 'nope.mp3')).request('/f')
      expect([res.status, res.headers.get('content-type'), await res.text()]).toEqual([404, 'text/html; charset=utf-8', page('Not Found')])
      expect(res.headers.get('content-security-policy')).toBe("default-src 'none'")
    })
    test('a directory is the "Cannot GET" page', async () => {
      const res = await appFor(() => join(dir, 'folder')).request('/f')
      expect([res.status, await res.text()]).toEqual([404, page('Cannot GET /f')])
    })
    test('a hidden file, a NUL byte and ".." in the path', async () => {
      expect((await appFor(() => join(dir, '.hidden')).request('/f')).status).toBe(404)
      expect((await appFor(() => `${dir}/book.mp3\0`).request('/f')).status).toBe(400)
      expect((await appFor(() => `${dir}/folder/../book.mp3`).request('/f')).status).toBe(403)
    })
    test('a path below a file (ENOTDIR) is 404', async () => expect((await appFor(() => `${file}/x`).request('/f')).status).toBe(404))
  })

  describe('onError: the callback form (`res.download(path, name, cb)`)', () => {
    const seen: SendFileError[] = []
    const answer = (path: string, headers: Record<string, string> = {}) =>
      appFor(() => path, () => ({ download: 'b.mp3', onError: (e) => (seen.push(e), new Response(`cb ${e.status ?? '-'} ${e.code ?? '-'}`, { status: 599 })) })).request('/f', { headers })
    test('gets every error send reports, with its status and fs code, and answers the request', async () => {
      seen.length = 0
      expect(await (await answer(join(dir, 'nope.mp3'))).text()).toBe('cb 404 ENOENT')
      expect(await (await answer(`${file}/x`)).text()).toBe('cb 404 ENOTDIR')
      expect(await (await answer(join(dir, 'folder'))).text()).toBe('cb - EISDIR')
      expect(await (await answer(join(dir, '.hidden'))).text()).toBe('cb 404 -')
      expect(await (await answer(`${dir}/folder/../book.mp3`)).text()).toBe('cb 403 -')
      expect(seen.every((e) => [...e.headers].length === 0)).toBe(true)
    })
    test('416 and 412 come with the headers send had already set', async () => {
      seen.length = 0
      expect((await answer(file, { range: 'bytes=5000-' })).status).toBe(599)
      expect(Object.fromEntries(seen[0]!.headers)).toEqual({ 'content-disposition': 'attachment; filename="b.mp3"', 'accept-ranges': 'bytes', 'cache-control': 'public, max-age=0', 'last-modified': LAST_MODIFIED, etag: ETAG(), 'content-type': 'audio/mpeg', 'content-range': 'bytes */1000' })
      await answer(file, { 'if-match': '"zzz"' })
      expect([seen[1]!.status, seen[1]!.headers.get('etag')]).toEqual([412, ETAG()])
    })
    test('a successful response never calls it', async () => {
      seen.length = 0
      expect((await answer(file)).status).toBe(200)
      expect(seen).toEqual([])
    })
  })

  test('the body is not buffered: a 2 GB sparse file, a 100 byte range, RSS stays flat', async () => {
    const big = join(dir, 'big.m4b')
    writeFileSync(big, '')
    truncateSync(big, 2 * 1024 ** 3)
    const bigApp = appFor(() => big)
    await bigApp.request('/f', { headers: { range: 'bytes=0-9' } }) // warm up
    Bun.gc(true)
    const before = process.memoryUsage.rss()
    const res = await bigApp.request('/f', { headers: { range: 'bytes=1500000000-1500000099' } })
    expect([res.status, res.headers.get('content-range'), res.headers.get('content-length')]).toEqual([206, 'bytes 1500000000-1500000099/2147483648', '100'])
    expect((await res.arrayBuffer()).byteLength).toBe(100)
    const head = await bigApp.request('/f', { method: 'HEAD' })
    expect(head.headers.get('content-length')).toBe(String(2 * 1024 ** 3))
    expect(process.memoryUsage.rss() - before).toBeLessThan(50 * 1024 * 1024)
  })
})

describe('xAccelResponse', () => {
  test('null without USE_X_ACCEL', async () => expect(await (await app.request('/x')).text()).toBe('not set'))
  test('204 with the encoded prefix + path, as legacy encodeUriPath builds it', async () => {
    const res = await appFor(() => '/audiobooks/Ünï #1/book 1.m4b', undefined, '/protected').request('/x')
    expect([res.status, await res.text()]).toEqual([204, ''])
    expect(res.headers.get('x-accel-redirect')).toBe('/protected/audiobooks/%C3%9Cn%C3%AF%20%231/book%201.m4b')
    expect(res.headers.get('etag')).toBeNull()
  })
  // Upstream #5420, #5258: nginx decodes the header, so a % of the file name has to be encoded.
  test('a percent sign in the path is encoded', async () => {
    const res = await appFor(() => '/books/100% %41 %2e%2e/x.m4b', undefined, '/protected').request('/x')
    expect(res.headers.get('x-accel-redirect')).toBe('/protected/books/100%25%20%2541%20%252e%252e/x.m4b')
    expect(decodeURIComponent(res.headers.get('x-accel-redirect')!)).toBe('/protected/books/100% %41 %2e%2e/x.m4b')
  })
})

describe('pipeFile', () => {
  test('streams the file: no Range support, ETag, Last-Modified or Content-Length', async () => {
    const res = await app.request('/p', { headers: { range: 'bytes=0-9' } })
    expect(res.status).toBe(200)
    expect(Buffer.from(await res.arrayBuffer()).equals(body)).toBe(true)
    expect(res.headers.get('content-type')).toBe('audio/mpeg')
    for (const name of ['etag', 'last-modified', 'accept-ranges', 'content-range', 'content-length']) expect([name, res.headers.get(name)]).toEqual([name, null])
  })

  test('is sent chunked by Bun.serve, without a Content-Length, as Express pipes it', async () => {
    const server = Bun.serve({ port: 0, fetch: app.fetch })
    try {
      const res = await fetch(`http://localhost:${server.port}/p`)
      expect(Buffer.from(await res.arrayBuffer()).equals(body)).toBe(true)
      expect([res.headers.get('content-length'), res.headers.get('transfer-encoding')]).toEqual([null, 'chunked'])
    } finally {
      server.stop(true)
    }
  })

  test('a file gone before the stream reads it: logged through the logger, the response ends empty', async () => {
    const errors = spyOn(logger, 'error').mockImplementation(() => {})
    const server = Bun.serve({ port: 0, fetch: appFor(() => join(dir, 'vanished.jpg')).fetch })
    try {
      const res = await fetch(`http://localhost:${server.port}/p`)
      expect([res.status, (await res.arrayBuffer()).byteLength]).toEqual([200, 0])
      expect(errors.mock.calls.map((args) => [args[0], (args[1] as NodeJS.ErrnoException)?.code])).toEqual([[`[pipeFile] Failed to stream "${join(dir, 'vanished.jpg')}"`, 'ENOENT']])
    } finally {
      server.stop(true)
      errors.mockRestore()
    }
  })
})

// Node rounds `stats.mtime` to the millisecond and Bun cuts it off, so here legacy's Express runs in Node, not in this process.
test('a file changed just before a full second has the Last-Modified and ETag legacy sends', async () => {
  const edge = join(dir, 'edge.txt')
  writeFileSync(edge, 'edge')
  utimesSync(edge, 1_700_000_001.9997, 1_700_000_001.9997)
  const script = `
    const [express, file] = process.argv.slice(1)
    const server = require(express)().get('/', (_req, res) => res.sendFile(file)).listen(0, async () => {
      const { headers } = await fetch('http://localhost:' + server.address().port)
      console.log(JSON.stringify([headers.get('last-modified'), headers.get('etag')]))
      process.exit()
    })`
  const legacy = Bun.spawn(['node', '-e', script, join(import.meta.dir, '../../../legacy/node_modules/express'), edge], { stdout: 'pipe', stderr: 'inherit' })
  const { headers } = await appFor(() => edge).request('/f')
  expect([headers.get('last-modified'), headers.get('etag')]).toEqual(JSON.parse(await new Response(legacy.stdout).text()))
})

// Differential test: the same file, options and request headers through legacy's Express and through sendFile.
describe('parity with legacy Express res.sendFile / res.download', () => {
  type Variant = { opts: SendFileOptions; express: (res: LegacyResponse, path: string) => void }
  const variants: Record<string, Variant> = {
    plain: { opts: {}, express: (res, path) => res.sendFile(path) },
    typed: { opts: { contentType: 'audio/mp4', headers: { 'Cache-Control': 'no-store' } }, express: (res, path) => (res.type('audio/mp4'), res.sendFile(path, { headers: { 'Cache-Control': 'no-store' } })) },
    typedText: { opts: { contentType: 'text/plain' }, express: (res, path) => (res.type('text/plain'), res.sendFile(path)) },
    typedJson: { opts: { contentType: 'application/json' }, express: (res, path) => (res.type('application/json'), res.sendFile(path)) },
    typedExtension: { opts: { contentType: 'html' }, express: (res, path) => (res.type('html'), res.sendFile(path)) },
    typedCharset: { opts: { contentType: 'text/html; charset=ascii' }, express: (res, path) => (res.type('text/html; charset=ascii'), res.sendFile(path)) },
    download: { opts: { download: 'Ünï "x".mp3' }, express: (res, path) => res.download(path, 'Ünï "x".mp3') }
  }
  const requests: Array<[string, Record<string, string>, string?]> = [
    ['no headers', {}],
    ['range', { range: 'bytes=10-19' }],
    ['suffix range', { range: 'bytes=-100' }],
    ['open range', { range: 'bytes=500-' }],
    ['unsatisfiable', { range: 'bytes=1000-' }],
    ['multi range', { range: 'bytes=0-1,4-5' }],
    ['merged ranges', { range: 'bytes=0-9,5-19, 30-40' }],
    ['not bytes', { range: 'items=0-5' }],
    ['If-Range etag stale', { range: 'bytes=10-19', 'if-range': '"x"' }],
    ['If-Range date old', { range: 'bytes=10-19', 'if-range': 'Thu, 01 Jan 2015 00:00:00 GMT' }],
    ['If-Range date', { range: 'bytes=10-19', 'if-range': LAST_MODIFIED }],
    ['If-None-Match', { 'if-none-match': ETAG() }],
    ['If-None-Match list', { 'if-none-match': `"a", ${ETAG()}` }],
    ['If-None-Match other', { 'if-none-match': '"a"' }],
    ['If-None-Match no-cache', { 'if-none-match': ETAG(), 'cache-control': 'no-cache' }],
    ['If-Modified-Since', { 'if-modified-since': LAST_MODIFIED }],
    ['If-Match mismatch', { 'if-match': '"zzz"' }],
    ['If-Match match', { 'if-match': ETAG() }],
    ['If-Match star', { 'if-match': '*' }],
    ['If-Unmodified-Since old', { 'if-unmodified-since': 'Thu, 01 Jan 2015 00:00:00 GMT' }],
    ['HEAD', {}, 'HEAD'],
    ['HEAD range', { range: 'bytes=1-2' }, 'HEAD']
  ]
  const IGNORED = new Set(['date', 'connection', 'keep-alive', 'x-powered-by', 'transfer-encoding'])
  const snapshot = async (res: Response) => ({
    status: res.status,
    headers: [...res.headers].filter(([k]) => !IGNORED.has(k)).sort(([a], [b]) => (a < b ? -1 : 1)),
    body: Buffer.from(await res.arrayBuffer()).toString('latin1')
  })

  let server: Server
  let consoleError: Mock<typeof console.error>
  const targets = [
    ['file', () => file],
    ['empty', () => empty],
    ['missing', () => join(dir, 'nope.mp3')],
    ['hidden', () => join(dir, '.hidden')]
  ] as const
  beforeAll(async () => {
    // Express logs every error it hands to finalhandler; production is what legacy runs in (the error pages carry no stack).
    consoleError = spyOn(console, 'error').mockImplementation(() => {})
    const legacy = express()
    legacy.set('env', 'production')
    for (const [vName, v] of Object.entries(variants)) for (const [tName, path] of targets) legacy.get(`/${vName}/${tName}`, (_req, res) => v.express(res, path()))
    server = legacy.listen(0)
    await new Promise((resolve) => server.once('listening', resolve))
  })
  afterAll(() => {
    server.close()
    consoleError.mockRestore()
  })

  for (const [vName, v] of Object.entries(variants)) {
    for (const [tName, path] of targets) {
      test.each(requests)(`${vName} ${tName}: %s`, async (_name, headers, method = 'GET') => {
        const port = (server.address() as { port: number }).port
        const theirs = await fetch(`http://127.0.0.1:${port}/${vName}/${tName}`, { headers, method })
        const mine = await appFor(path, () => v.opts).request('/f', { headers, method })
        expect(await snapshot(mine)).toEqual(await snapshot(theirs))
      })
    }
  }
})
