import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from '../../src/app'
import { loadConfig } from '../../src/config'
import { buildDeps } from '../../src/composition'
import type { AppDeps } from '../../src/app'

const FIXTURE_DB = join(import.meta.dir, '../../../contract/fixtures/data/config/absdatabase.sqlite')

let dir: string
const opened: AppDeps[] = []
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'abs-app-'))
})
afterEach(() => {
  while (opened.length) opened.pop()!.sqlite.close()
  rmSync(dir, { recursive: true, force: true })
})

async function appFor(opts: { fixture?: boolean; env?: Record<string, string> } = {}) {
  if (opts.fixture) copyFileSync(FIXTURE_DB, join(dir, 'absdatabase.sqlite'))
  const config = loadConfig({
    CONFIG_PATH: dir,
    METADATA_PATH: join(dir, 'metadata'),
    SQLITE_CUSTOM_LIB_PATH: process.env.SQLITE_CUSTOM_LIB_PATH,
    ...opts.env
  })
  const deps = await buildDeps(config)
  opened.push(deps)
  return { app: createApp(deps), deps }
}

describe('parity headers and base path', () => {
  test('GET /audiobookshelf/ping', async () => {
    const { app } = await appFor()
    const res = await app.request('/audiobookshelf/ping')
    expect(res.status).toBe(200)
    expect(await res.text()).toBe('{"success":true}')
    expect(res.headers.get('content-type')).toBe('application/json; charset=utf-8')
    expect(res.headers.get('referrer-policy')).toBe('no-referrer')
    expect(res.headers.get('content-security-policy')).toBe("frame-ancestors 'self'")
    expect(res.headers.get('x-powered-by')).toBeNull()
  })

  test('GET /ping without the prefix is rewritten to the base path', async () => {
    const { app } = await appFor()
    const res = await app.request('/ping')
    expect(res.status).toBe(200)
    expect(await res.text()).toBe('{"success":true}')
    expect(res.headers.get('referrer-policy')).toBe('no-referrer')
  })

  test('trailing slash still matches (Express non-strict routing)', async () => {
    const { app } = await appFor()
    expect((await app.request('/audiobookshelf/ping/')).status).toBe(200)
  })

  test('empty ROUTER_BASE_PATH serves from the root', async () => {
    const { app } = await appFor({ env: { ROUTER_BASE_PATH: '' } })
    expect((await app.request('/ping')).status).toBe(200)
  })

  test('ALLOW_IFRAME=1 omits the CSP header', async () => {
    const { app } = await appFor({ env: { ALLOW_IFRAME: '1' } })
    const res = await app.request('/ping')
    expect(res.headers.get('content-security-policy')).toBeNull()
    expect(res.headers.get('referrer-policy')).toBe('no-referrer')
  })

  test('unknown path under the base path is a 404 that still carries the parity headers', async () => {
    const { app } = await appFor()
    const res = await app.request('/audiobookshelf/nope')
    expect(res.status).toBe(404)
    expect(res.headers.get('referrer-policy')).toBe('no-referrer')
  })
})

describe('GET /healthcheck', () => {
  test('200 OK as Express sendStatus', async () => {
    const { app } = await appFor()
    const res = await app.request('/audiobookshelf/healthcheck')
    expect(res.status).toBe(200)
    expect(await res.text()).toBe('OK')
    expect(res.headers.get('content-type')).toBe('text/plain; charset=utf-8')
  })
})

describe('GET /status', () => {
  test('fresh DB: not initialised, exposes config and metadata paths', async () => {
    const { app, deps } = await appFor()
    const res = await app.request('/audiobookshelf/status')
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('application/json; charset=utf-8')
    expect(await res.json()).toEqual({
      app: 'audiobookshelf',
      serverVersion: '2.39.0',
      isInit: false,
      language: 'en-us',
      authMethods: ['local'],
      authFormData: { authLoginCustomMessage: '' },
      ConfigPath: deps.config.configPath,
      MetadataPath: deps.config.metadataPath
    })
  })

  test('fresh DB: default server-settings row is created like legacy (key order and values)', async () => {
    const { deps } = await appFor()
    const row = deps.sqlite.query<{ value: string }, []>("SELECT value FROM settings WHERE key = 'server-settings'").get()
    const value = JSON.parse(row!.value)
    expect(Object.keys(value).slice(0, 6)).toEqual(['id', 'tokenSecret', 'scannerFindCovers', 'scannerCoverProvider', 'scannerParseSubtitle', 'scannerPreferMatchedMetadata'])
    expect(value).toMatchObject({
      id: 'server-settings',
      tokenSecret: null,
      homeBookshelfView: 1,
      sortingPrefixes: ['the', 'a'],
      rateLimitLoginRequests: 10,
      rateLimitLoginWindow: 600000,
      version: '2.39.0',
      authActiveAuthMethods: ['local'],
      authOpenIDMobileRedirectURIs: ['audiobookshelf://oauth']
    })
    expect('authOpenIDSubfolderForRedirectURLs' in value).toBe(false)
  })

  test('fixture DB: initialised, no paths, current server version', async () => {
    const { app } = await appFor({ fixture: true })
    const body = (await (await app.request('/audiobookshelf/status')).json()) as Record<string, unknown>
    expect(body.isInit).toBe(true)
    expect(body.serverVersion).toBe('2.39.0')
    expect('ConfigPath' in body).toBe(false)
    expect('MetadataPath' in body).toBe(false)
  })

  test('opening a 2.38.0 DB records the upgrade in server-settings and keeps the token secret', async () => {
    const { deps } = await appFor({ fixture: true })
    const value = JSON.parse(deps.sqlite.query<{ value: string }, []>("SELECT value FROM settings WHERE key = 'server-settings'").get()!.value)
    expect(value.version).toBe('2.39.0')
    expect(typeof value.tokenSecret).toBe('string')
  })
})

describe('ETag', () => {
  test('second request with If-None-Match of the first ETag is a 304', async () => {
    const { app } = await appFor()
    const first = await app.request('/audiobookshelf/ping')
    const etag = first.headers.get('etag')
    expect(etag).toMatch(/^W\//)
    const second = await app.request('/audiobookshelf/ping', { headers: { 'if-none-match': etag! } })
    expect(second.status).toBe(304)
    expect(second.headers.get('referrer-policy')).toBe('no-referrer')
  })

  test('a different ETag is a 200', async () => {
    const { app } = await appFor()
    const res = await app.request('/audiobookshelf/ping', { headers: { 'if-none-match': 'W/"nope"' } })
    expect(res.status).toBe(200)
  })
})
