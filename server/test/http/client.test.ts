import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from '../../src/app'
import { warnWithoutClient } from '../../src/routes/client'
import { BASE, legacyTokens, login, logPrefix, logs, makeApp, useTempDir } from '../auth/helpers'

useTempDir()

const INDEX = '<!doctype html><title>client</title>'
const OUTSIDE = 'outside the dist'
let root: string
let dist: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'abs-client-'))
  dist = join(root, 'dist')
  for (const dir of ['assets', 'libarchive/wasm-gen', '.hidden']) mkdirSync(join(dist, dir), { recursive: true })
  const files = {
    'index.html': INDEX,
    'assets/app-1.js': 'app()',
    'sw.js': 'sw()',
    'manifest.webmanifest': '{}',
    'with space%.txt': 'odd name',
    'libarchive/wasm-gen/libarchive.wasm': 'wasm',
    '.secret': 'hidden content',
    '.hidden/file.txt': 'hidden content'
  }
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dist, name), content)
  writeFileSync(join(root, 'outside.txt'), OUTSIDE)
  mkdirSync(join(root, 'dist-other'))
  writeFileSync(join(root, 'dist-other/file.txt'), OUTSIDE)
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

const HTML = 'text/html,application/xhtml+xml,*/*;q=0.8'

async function client(env: Record<string, string> = {}) {
  const { app, deps } = await makeApp({ env: { CLIENT_DIST_PATH: dist, ...env } })
  const get = (path: string, accept = '*/*', init: RequestInit = {}) => app.request(path, { ...init, headers: { accept, ...(init.headers as Record<string, string>) } })
  return { app, deps, get }
}

async function expectIndex(res: Response) {
  expect(res.status).toBe(200)
  expect(res.headers.get('content-type')).toBe('text/html; charset=UTF-8')
  expect(res.headers.get('cache-control')).toBe('public, max-age=0')
  expect(await res.text()).toBe(INDEX)
}

async function expectNotFound(res: Response) {
  expect(res.status).toBe(404)
  expect(await res.text()).toContain('<pre>Cannot ')
}

// The same rules under a base path and at the root.
describe.each([BASE, ''])('client serving with ROUTER_BASE_PATH=%j', (base) => {
  const env = { ROUTER_BASE_PATH: base }

  test('the base path is index.html', async () => {
    const { get } = await client(env)
    for (const path of ['/', base || '/', `${base}/`, `${base}/?standalone=true`]) await expectIndex(await get(path))
  })

  test('a page of the app is index.html for a browser, and for */* when its last segment has no dot', async () => {
    const { get } = await client(env)
    for (const path of [`${base}/item/abc`, '/item/abc', `${base}/library/a/series/b.c`]) await expectIndex(await get(path, HTML))
    for (const path of [`${base}/login`, `${base}/login/`]) await expectIndex(await get(path))
    await expectNotFound(await get(`${base}/nope.txt`))
  })

  test('files have their type', async () => {
    const { get } = await client(env)
    for (const [path, type, body] of [
      ['/assets/app-1.js', /^(text|application)\/javascript/, 'app()'],
      ['/sw.js', /^(text|application)\/javascript/, 'sw()'],
      ['/manifest.webmanifest', /^application\/manifest\+json$/, '{}'],
      ['/libarchive/wasm-gen/libarchive.wasm', /^application\/wasm$/, 'wasm'],
      ['/with%20space%25.txt', /^text\/plain/, 'odd name']
    ] as const) {
      const res = await get(`${base}${path}`)
      expect([path, res.status]).toEqual([path, 200])
      expect(res.headers.get('content-type')).toMatch(type)
      expect(await res.text()).toBe(body)
    }
  })

  test('a segment too long for a file name is no error', async () => {
    const { get } = await client(env)
    const long = 'a'.repeat(5000)
    await expectIndex(await get(`${base}/${long}`, HTML))
    await expectNotFound(await get(`${base}/${long}.txt`))
  })

  test('a missing file under assets never falls back', async () => {
    const { get } = await client(env)
    for (const path of ['/assets/old.js', '/assets/old', '/assets', '/x/..%2fassets/old']) await expectNotFound(await get(`${base}${path}`, HTML))
  })

  test('nothing outside the dist, no hidden file, no undecodable path', async () => {
    const { get } = await client(env)
    for (const path of ['/%2e%2e/outside.txt', '/..%2foutside.txt', '/..%2fdist-other%2ffile.txt', '/.secret', '/.hidden/file.txt', '/%E0%A4%A', '/sw.js%00']) {
      await expectNotFound(await get(`${base}${path}`))
      const html = await get(`${base}${path}`, HTML) // may be the app, never the file
      expect(await html.text()).not.toMatch(/hidden content|outside the dist/)
    }
    // Neither names a file, and an extension-less last segment must not turn them into the app.
    for (const path of ['/%E0%A4%A', '/..%2foutside', '/x%00']) await expectNotFound(await get(`${base}${path}`, HTML))
  })

  test('server paths are never answered by the client', async () => {
    const { app, deps, get } = await client(env)
    const paths = ['/hls/nope', '/public/nope', '/feed', '/feed/nope/x', '/auth/nope', '/socket.io', '/init', '/status/x', '/healthcheck/x', '/ping/x', '/logout', '/API/nope', '/%70ublic/nope', '/x/..%2fpublic/nope']
    const without = createApp({ ...deps, config: { ...deps.config, clientDistPath: join(root, 'missing') } })
    for (const path of paths) {
      const [res, before] = [await get(`${base}${path}`, HTML), await without.request(`${base}${path}`, { headers: { accept: HTML } })]
      expect([path, res.status, await res.text()]).toEqual([path, before.status, await before.text()])
      expect([path, res.status]).toEqual([path, 404])
    }
    expect((await get(`${base}/api/nope`, HTML)).status).toBe(401)
    await expectNotFound(await get(`${base}/api/nope`, HTML, { headers: { authorization: `Bearer ${legacyTokens.accessToken}` } }))
    // `..` behind an encoded slash must not lead out of a server path into a page of the app.
    for (const accept of [HTML, '*/*']) await expectNotFound(await get(`${base}/public/..%2fitem/abc`, accept))
    // Only the whole first segment counts.
    await expectIndex(await get(`${base}/statuses`, HTML))
  })
})

describe('client serving', () => {
  test('only GET and HEAD', async () => {
    const { app, get } = await client()
    for (const method of ['POST', 'PUT', 'OPTIONS']) await expectNotFound(await app.request(`${BASE}/item/abc`, { method, headers: { accept: HTML } }))
    // The client routes add nothing to the methods another route allows.
    expect((await app.request(`${BASE}/login`, { method: 'OPTIONS' })).headers.get('allow')).toBe('POST')
    const head = await get(`${BASE}/item/abc`, HTML, { method: 'HEAD' })
    expect([head.status, head.headers.get('content-length'), await head.text()]).toEqual([200, String(INDEX.length), ''])
  })

  test('a path that only starts like the base path is not under it', async () => {
    const { get } = await client()
    await expectNotFound(await get(`${BASE}x/item`, HTML))
  })

  test('304 for the ETag it sent', async () => {
    const { get } = await client()
    for (const path of ['/sw.js', '/item/abc']) {
      const etag = (await get(BASE + path)).headers.get('etag')!
      expect(etag).toStartWith('W/"')
      expect((await get(BASE + path, '*/*', { headers: { 'if-none-match': etag } })).status).toBe(304)
    }
  })

  test('index.html may not be framed, unless ALLOW_IFRAME=1', async () => {
    expect((await (await client()).get(`${BASE}/`)).headers.get('content-security-policy')).toBe("frame-ancestors 'self'")
    expect((await (await client({ ALLOW_IFRAME: '1' })).get(`${BASE}/`)).headers.get('content-security-policy')).toBeNull()
  })

  test('without a client build: 404 as before, and a warning at start', async () => {
    const missing = join(root, 'missing')
    const { deps, get } = await client({ CLIENT_DIST_PATH: missing })
    for (const path of ['/', `${BASE}/item/abc`, `${BASE}/sw.js`]) await expectNotFound(await get(path, HTML))
    expect(logs.warn).not.toHaveBeenCalled() // not per request
    warnWithoutClient(deps.config)
    expect(logs.warn.mock.calls).toEqual([[logPrefix('WARN'), `[Server] No client build in "${missing}": the web client is not served`]])
    warnWithoutClient({ ...deps.config, clientDistPath: dist })
    expect(logs.warn).toHaveBeenCalledTimes(1)
  })

  test('the API still works beside it', async () => {
    const { app } = await client()
    expect((await login(app, 'user')).status).toBe(200)
    expect(await (await app.request('/ping', { headers: { accept: HTML } })).json()).toEqual({ success: true })
  })
})
