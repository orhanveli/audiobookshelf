import { Database } from 'bun:sqlite'
import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from '../../src/app'
import { loadConfig } from '../../src/config'
import { buildDeps } from '../../src/composition'
import type { AppDeps } from '../../src/deps'
import baselineSql from '../../src/db/baseline.sql' with { type: 'text' }

const FIXTURE_DB = join(import.meta.dir, '../../../contract/fixtures/data/config/absdatabase.sqlite')

const LEGACY_KEYS = [
  'id', 'tokenSecret', 'scannerFindCovers', 'scannerCoverProvider', 'scannerParseSubtitle', 'scannerPreferMatchedMetadata',
  'scannerDisableWatcher', 'storeCoverWithItem', 'storeMetadataWithItem', 'metadataFileFormat', 'rateLimitLoginRequests',
  'rateLimitLoginWindow', 'allowIframe', 'backupPath', 'backupSchedule', 'backupsToKeep', 'maxBackupSize', 'loggerDailyLogsToKeep',
  'loggerScannerLogsToKeep', 'homeBookshelfView', 'bookshelfView', 'podcastEpisodeSchedule', 'sortingIgnorePrefix', 'sortingPrefixes',
  'chromecastEnabled', 'dateFormat', 'timeFormat', 'language', 'allowedOrigins', 'logLevel', 'version', 'buildNumber',
  'authLoginCustomMessage', 'authActiveAuthMethods', 'authOpenIDIssuerURL', 'authOpenIDAuthorizationURL', 'authOpenIDTokenURL',
  'authOpenIDUserInfoURL', 'authOpenIDJwksURL', 'authOpenIDLogoutURL', 'authOpenIDClientID', 'authOpenIDClientSecret',
  'authOpenIDTokenSigningAlgorithm', 'authOpenIDButtonText', 'authOpenIDAutoLaunch', 'authOpenIDAutoRegister',
  'authOpenIDMatchExistingBy', 'authOpenIDMobileRedirectURIs', 'authOpenIDGroupClaim', 'authOpenIDAdvancedPermsClaim'
]

/** Seed a settings row before buildDeps so load() goes through the stored-row path. */
function seedSettings(value: Record<string, unknown>) {
  const db = new Database(join(dir, 'absdatabase.sqlite'), { create: true })
  db.run(baselineSql)
  db.run("INSERT INTO migrationsMeta (key, value) VALUES ('version', '2.35.0'), ('maxVersion', '2.35.0')")
  db.run("INSERT INTO settings (key, value, createdAt, updatedAt) VALUES ('server-settings', ?, '2022-01-01 00:00:00.000 +00:00', '2022-01-01 00:00:00.000 +00:00')", [JSON.stringify(value)])
  db.close()
}

let dir: string
const opened: AppDeps[] = []
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'abs-app-'))
})
afterEach(() => {
  while (opened.length) {
    const deps = opened.pop()!
    deps.shares.close()
    deps.sqlite.close()
  }
  rmSync(dir, { recursive: true, force: true })
})

async function appFor(opts: { fixture?: boolean; env?: Record<string, string> } = {}) {
  if (opts.fixture) copyFileSync(FIXTURE_DB, join(dir, 'absdatabase.sqlite'))
  const config = loadConfig({
    CONFIG_PATH: dir,
    METADATA_PATH: join(dir, 'metadata'),
    CLIENT_DIST_PATH: join(dir, 'no-client'), // a local client build must not change the 404 cases
    SQLITE_CUSTOM_LIB_PATH: process.env.SQLITE_CUSTOM_LIB_PATH,
    ...opts.env
  })
  // The fixture's share is logged when the registry loads it (legacy ShareManager does too).
  const info = spyOn(console, 'info').mockImplementation(() => {})
  const deps = await buildDeps(config).finally(() => info.mockRestore())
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

  test('ALLOW_IFRAME=1 on a fresh DB keeps the CSP on first boot (legacy applies the override only in construct())', async () => {
    const { app, deps } = await appFor({ env: { ALLOW_IFRAME: '1' } })
    const res = await app.request('/ping')
    expect(deps.settings.serverSettings.allowIframe).toBe(false)
    expect(res.headers.get('content-security-policy')).toBe("frame-ancestors 'self'")
    expect(res.headers.get('referrer-policy')).toBe('no-referrer')
  })

  test('ALLOW_IFRAME=1 with a stored row sets allowIframe and omits the CSP', async () => {
    seedSettings({ id: 'server-settings', tokenSecret: 'x', metadataFileFormat: 'json', bookshelfView: 1, allowIframe: false })
    const { app, deps } = await appFor({ env: { ALLOW_IFRAME: '1' } })
    const res = await app.request('/ping')
    expect(deps.settings.serverSettings.allowIframe).toBe(true)
    expect(res.headers.get('content-security-policy')).toBeNull()
    expect(res.headers.get('referrer-policy')).toBe('no-referrer')
  })

})

// Express falls through to finalhandler for an unknown path: an HTML page naming the ORIGINAL url (before the base
// path rewrite), its own CSP (replacing frame-ancestors), nosniff, and no ETag because it is not sent via res.send.
const page = (message: string) =>
  `<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<title>Error</title>\n</head>\n<body>\n<pre>${message}</pre>\n</body>\n</html>\n`

describe('unknown paths (finalhandler 404)', () => {
  test('GET under the base path', async () => {
    const { app } = await appFor()
    const res = await app.request('/audiobookshelf/nope')
    const body = page('Cannot GET /audiobookshelf/nope')
    expect(res.status).toBe(404)
    expect(await res.text()).toBe(body)
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8')
    expect(res.headers.get('content-length')).toBe(String(Buffer.byteLength(body)))
    expect(res.headers.get('content-security-policy')).toBe("default-src 'none'")
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    expect(res.headers.get('referrer-policy')).toBe('no-referrer')
    expect(res.headers.get('etag')).toBeNull()
    expect(res.headers.get('x-powered-by')).toBeNull()
  })

  test('names the path as requested, not the base-path-rewritten one', async () => {
    const { app } = await appFor()
    expect(await (await app.request('/nope')).text()).toBe(page('Cannot GET /nope'))
  })

  test('the CSP is default-src none even when allowIframe is on', async () => {
    seedSettings({ id: 'server-settings', tokenSecret: 'x', metadataFileFormat: 'json', bookshelfView: 1, allowIframe: true })
    const { app } = await appFor()
    expect((await app.request('/nope')).headers.get('content-security-policy')).toBe("default-src 'none'")
  })

  test('other methods: Cannot POST, and HEAD has the headers without a body', async () => {
    const { app } = await appFor()
    expect(await (await app.request('/ping', { method: 'POST' })).text()).toBe(page('Cannot POST /ping'))
    const head = await app.request('/nope', { method: 'HEAD' })
    expect(head.status).toBe(404)
    expect(await head.text()).toBe('')
    expect(head.headers.get('content-length')).toBe(String(Buffer.byteLength(page('Cannot HEAD /nope'))))
  })

  test('keeps the trailing slash and query is not part of the name', async () => {
    const { app } = await appFor()
    expect(await (await app.request('/nope/?a=1')).text()).toBe(page('Cannot GET /nope/'))
  })

  test('encodes and escapes the path like encodeurl + escape-html', async () => {
    const { app } = await appFor()
    expect(await (await app.request("/a'b&c<d>e%22f")).text()).toBe(page('Cannot GET /a&#39;b&amp;c%3Cd%3Ee%22f'))
    expect(await (await app.request('/%C3%BC%20x')).text()).toBe(page('Cannot GET /%C3%BC%20x'))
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

  // Legacy Logger.isDev treats an unset NODE_ENV as production (INFO); bun test itself sets NODE_ENV=test.
  test.each([
    ['unset', undefined, 2],
    ['production', 'production', 2],
    ['development', 'development', 0]
  ])('fresh DB: logLevel default follows AppConfig.isDev (NODE_ENV %s)', async (_label, nodeEnv, level) => {
    const { deps } = await appFor({ env: nodeEnv ? { NODE_ENV: nodeEnv } : {} })
    expect(deps.settings.serverSettings.logLevel).toBe(level)
  })

  test('fresh DB: default server-settings row is created like legacy (key order and values)', async () => {
    const { deps } = await appFor()
    const row = deps.sqlite.query<{ value: string }, []>("SELECT value FROM settings WHERE key = 'server-settings'").get()
    const value = JSON.parse(row!.value)
    // Legacy ServerSettings.toJSON() order; authOpenIDSubfolderForRedirectURLs is undefined (omitted) by default.
    expect(Object.keys(value)).toEqual(LEGACY_KEYS)
    expect(value).toMatchObject({
      id: 'server-settings',
      homeBookshelfView: 1,
      sortingPrefixes: ['the', 'a'],
      rateLimitLoginRequests: 10,
      rateLimitLoginWindow: 600000,
      version: '2.39.0',
      authActiveAuthMethods: ['local'],
      authOpenIDMobileRedirectURIs: ['audiobookshelf://oauth']
    })
    // Task 8: TokenService.init generates and stores the JWT secret on a fresh DB, as legacy's initTokenSecret does.
    expect(Buffer.from(value.tokenSecret, 'base64')).toHaveLength(256)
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
  test('ETag is the Express (etag package) weak format, same value legacy sends for /ping', async () => {
    const { app } = await appFor()
    const res = await app.request('/audiobookshelf/ping')
    expect(res.headers.get('etag')).toBe('W/"10-oV4hJxRVSENxc/wX8+mA4/Pe4tA"')
  })

  test('second request with If-None-Match of the first ETag is a 304 that keeps the parity headers', async () => {
    const { app } = await appFor()
    const first = await app.request('/audiobookshelf/ping')
    const etag = first.headers.get('etag')
    expect(etag).toMatch(/^W\//)
    const second = await app.request('/audiobookshelf/ping', { headers: { 'if-none-match': etag! } })
    expect(second.status).toBe(304)
    expect(second.headers.get('etag')).toBe(etag!)
    expect(second.headers.get('referrer-policy')).toBe('no-referrer')
    expect(second.headers.get('content-security-policy')).toBe("frame-ancestors 'self'")
    expect(second.headers.get('content-type')).toBeNull()
    expect(second.headers.get('x-powered-by')).toBeNull()
  })

  test('the 304 omits the CSP when allowIframe is on, like the 200', async () => {
    seedSettings({ id: 'server-settings', tokenSecret: 'x', metadataFileFormat: 'json', bookshelfView: 1, allowIframe: true })
    const { app } = await appFor()
    const etag = (await app.request('/ping')).headers.get('etag')!
    const res = await app.request('/ping', { headers: { 'if-none-match': etag } })
    expect(res.status).toBe(304)
    expect(res.headers.get('content-security-policy')).toBeNull()
    expect(res.headers.get('referrer-policy')).toBe('no-referrer')
  })

  test('request Cache-Control: no-cache gets the full 200 (browser hard reload)', async () => {
    const { app } = await appFor()
    const etag = (await app.request('/audiobookshelf/ping')).headers.get('etag')!
    const res = await app.request('/audiobookshelf/ping', { headers: { 'if-none-match': etag, 'cache-control': 'no-cache' } })
    expect(res.status).toBe(200)
    expect(await res.text()).toBe('{"success":true}')
  })

  test('a different ETag is a 200', async () => {
    const { app } = await appFor()
    const res = await app.request('/audiobookshelf/ping', { headers: { 'if-none-match': 'W/"nope"' } })
    expect(res.status).toBe(200)
  })
})

describe('stored rows from older versions', () => {
  const openid = {
    authOpenIDIssuerURL: 'https://i', authOpenIDAuthorizationURL: 'https://a', authOpenIDTokenURL: 'https://t',
    authOpenIDUserInfoURL: 'https://u', authOpenIDJwksURL: 'https://j', authOpenIDClientID: 'id', authOpenIDClientSecret: 'secret'
  }

  test('/status adds the OpenID button fields only when openid is active', async () => {
    seedSettings({ id: 'server-settings', tokenSecret: 'x', metadataFileFormat: 'json', homeBookshelfView: 1, bookshelfView: 1, ...openid, authActiveAuthMethods: ['local', 'openid'], authOpenIDButtonText: 'Go', authOpenIDAutoLaunch: true })
    const { app } = await appFor()
    const body = (await (await app.request('/status')).json()) as any
    expect(body.authMethods).toEqual(['local', 'openid'])
    expect(body.authFormData).toEqual({ authLoginCustomMessage: '', authOpenIDButtonText: 'Go', authOpenIDAutoLaunch: true })
  })

  test('openid is dropped when its settings are incomplete', async () => {
    seedSettings({ id: 'server-settings', tokenSecret: 'x', metadataFileFormat: 'json', bookshelfView: 1, authActiveAuthMethods: ['openid'] })
    const { app } = await appFor()
    const body = (await (await app.request('/status')).json()) as any
    expect(body.authMethods).toEqual(['local'])
    expect(body.authFormData).toEqual({ authLoginCustomMessage: '' })
  })

  test('legacy migrations: renamed keys, missing homeBookshelfView/metadataFileFormat, defaults for absent keys', async () => {
    seedSettings({ id: 'server-settings', tokenSecret: 'x', storeCoverWithBook: true, storeMetadataWithBook: true, bookshelfView: 1 })
    const { deps } = await appFor()
    expect(deps.settings.serverSettings).toMatchObject({
      storeCoverWithItem: true,
      storeMetadataWithItem: true,
      homeBookshelfView: 1, // copied from bookshelfView (added in 2.1.3)
      metadataFileFormat: 'json', // 'abs' for old rows, then forced to json
      sortingPrefixes: ['the'],
      backupsToKeep: 2,
      language: 'en-us',
      buildNumber: 1,
      version: '2.39.0'
    })
    expect(deps.settings.serverSettings.tokenSecret).toBe('x')
  })
})

describe('BACKUP_PATH override', () => {
  test('stored row: env value replaces the stored backupPath', async () => {
    seedSettings({ id: 'server-settings', tokenSecret: 'x', metadataFileFormat: 'json', bookshelfView: 1, backupPath: '/stored/backups' })
    const { deps } = await appFor({ env: { BACKUP_PATH: '/env/backups' } })
    expect(deps.settings.serverSettings.backupPath).toBe('/env/backups')
  })

  test('stored row without env keeps the stored backupPath', async () => {
    seedSettings({ id: 'server-settings', tokenSecret: 'x', metadataFileFormat: 'json', bookshelfView: 1, backupPath: '/stored/backups' })
    const { deps } = await appFor()
    expect(deps.settings.serverSettings.backupPath).toBe('/stored/backups')
  })

  test('fresh DB: legacy constructor default, env not applied', async () => {
    const { deps } = await appFor({ env: { BACKUP_PATH: '/env/backups' } })
    expect(deps.settings.serverSettings.backupPath).toBe(`${deps.config.metadataPath}/backups`)
  })

  test('fresh DB without env: default under METADATA_PATH', async () => {
    const { deps } = await appFor()
    expect(deps.settings.serverSettings.backupPath).toBe(`${deps.config.metadataPath}/backups`)
  })

  // Legacy: Path.join(global.MetadataPath, 'backups'), which normalizes separators.
  test('fresh DB: default is path.join(metadataPath, "backups"), so a trailing slash does not double up', async () => {
    const { deps } = await appFor({ env: { METADATA_PATH: `${join(dir, 'meta')}/` } })
    expect(deps.settings.serverSettings.backupPath).toBe(join(dir, 'meta', 'backups'))
  })

  test('stored row with an empty backupPath falls back to path.join(metadataPath, "backups")', async () => {
    seedSettings({ id: 'server-settings', tokenSecret: 'x', metadataFileFormat: 'json', bookshelfView: 1, backupPath: '' })
    const { deps } = await appFor({ env: { METADATA_PATH: `${join(dir, 'meta')}/` } })
    expect(deps.settings.serverSettings.backupPath).toBe(join(dir, 'meta', 'backups'))
  })
})

describe('CORS (legacy Server.js middleware)', () => {
  const ITEM = '2931a0f4-0000-4000-8000-000000000001'
  const cors = (res: Response) => ({
    origin: res.headers.get('access-control-allow-origin'),
    methods: res.headers.get('access-control-allow-methods'),
    headers: res.headers.get('access-control-allow-headers'),
    credentials: res.headers.get('access-control-allow-credentials')
  })
  const none = { origin: null, methods: null, headers: null, credentials: null }
  const allowed = (origin: string) => ({ origin, methods: 'GET, POST, PATCH, PUT, DELETE, OPTIONS', headers: '*', credentials: 'true' })

  test('off by default: no CORS headers, even for a known origin', async () => {
    const { app } = await appFor()
    expect(cors(await app.request('/ping', { headers: { origin: 'http://localhost' } }))).toEqual(none)
  })

  test.each([
    [`/audiobookshelf/api/items/${ITEM}/cover`, 'capacitor://localhost', 404], // the cover GET itself needs no auth (no route until Task 9)
    [`/audiobookshelf/api/items/${ITEM}/ebook/12`, 'http://localhost', 401],
    [`/api/items/${ITEM}/cover/3`, 'http://localhost', 401], // before the base path is added
    [`/api/items/${ITEM}/covers`, 'http://localhost', 401] // legacy regex is not anchored
  ])('cover/ebook path %s allows %s', async (path, origin, status) => {
    const { app } = await appFor()
    const res = await app.request(path, { headers: { origin } })
    expect(cors(res)).toEqual(allowed(origin))
    // Auth runs before route matching, so an anonymous request is a 401; the headers ride along either way.
    expect(res.status).toBe(status)
  })

  test('cover path with an unknown origin gets nothing', async () => {
    const { app } = await appFor()
    expect(cors(await app.request(`/audiobookshelf/api/items/${ITEM}/cover`, { headers: { origin: 'http://evil' } }))).toEqual(none)
  })

  test('other paths and a request without Origin get nothing; the regex only looks at the path, not the query', async () => {
    const { app } = await appFor()
    expect(cors(await app.request(`/audiobookshelf/api/items/${ITEM}/cover`))).toEqual(none)
    expect(cors(await app.request(`/ping?u=/api/items/${ITEM}/cover`, { headers: { origin: 'http://localhost' } }))).toEqual(none)
    expect(cors(await app.request(`/audiobookshelf/api/items/${ITEM.slice(1)}/cover`, { headers: { origin: 'http://localhost' } }))).toEqual(none)
  })

  test('allowedOrigins setting enables CORS on every path for those origins (and the two built-in ones)', async () => {
    seedSettings({ id: 'server-settings', tokenSecret: 'x', metadataFileFormat: 'json', bookshelfView: 1, allowedOrigins: ['https://my.app'] })
    const { app } = await appFor()
    expect(cors(await app.request('/ping', { headers: { origin: 'https://my.app' } }))).toEqual(allowed('https://my.app'))
    expect(cors(await app.request('/ping', { headers: { origin: 'http://localhost' } }))).toEqual(allowed('http://localhost'))
    expect(cors(await app.request('/ping', { headers: { origin: 'http://evil' } }))).toEqual(none)
    expect(cors(await app.request('/ping'))).toEqual(none)
  })

  test('allowedOrigins is read per request, so a settings change applies without a restart', async () => {
    const { app, deps } = await appFor()
    expect(cors(await app.request('/ping', { headers: { origin: 'https://my.app' } }))).toEqual(none)
    deps.settings.serverSettings.allowedOrigins = ['https://my.app']
    expect(cors(await app.request('/ping', { headers: { origin: 'https://my.app' } }))).toEqual(allowed('https://my.app'))
  })

  test.each([
    ['ALLOW_CORS=1', { ALLOW_CORS: '1' }],
    ['NODE_ENV=development', { NODE_ENV: 'development' }]
  ])('%s reflects any origin', async (_label, env) => {
    const { app } = await appFor({ env })
    expect(cors(await app.request('/ping', { headers: { origin: 'http://evil' } }))).toEqual(allowed('http://evil'))
  })

  test('ALLOW_CORS=1 without an Origin header sends the literal "undefined", as Express res.header does', async () => {
    const { app } = await appFor({ env: { ALLOW_CORS: '1' } })
    expect(cors(await app.request('/ping')).origin).toBe('undefined')
  })

  test('OPTIONS from an allowed origin is answered 200 OK before routing, with the parity headers', async () => {
    const { app } = await appFor({ env: { ALLOW_CORS: '1' } })
    const res = await app.request('/anything/at/all', { method: 'OPTIONS', headers: { origin: 'http://evil' } })
    expect(res.status).toBe(200)
    expect(await res.text()).toBe('OK')
    expect(res.headers.get('content-type')).toBe('text/plain; charset=utf-8')
    expect(res.headers.get('etag')).toBe('W/"2-nOO9QiTIwXgNtWtBJezz8kv3SLc"')
    expect(cors(res)).toEqual(allowed('http://evil'))
    expect(res.headers.get('referrer-policy')).toBe('no-referrer')
    expect(res.headers.get('content-security-policy')).toBe("frame-ancestors 'self'")
  })

  test('CORS headers survive the 304', async () => {
    const { app } = await appFor({ env: { ALLOW_CORS: '1' } })
    const etag = (await app.request('/ping', { headers: { origin: 'http://localhost' } })).headers.get('etag')!
    const res = await app.request('/ping', { headers: { origin: 'http://localhost', 'if-none-match': etag } })
    expect(res.status).toBe(304)
    expect(cors(res)).toEqual(allowed('http://localhost'))
  })
})

// Express answers OPTIONS on a known route itself (router sendOptionsResponse), via res.send: Allow, body = Allow, ETag.
// Expected values were read from legacy over a real socket (OPTIONS /audiobookshelf/ping and /status).
describe('implicit OPTIONS on known routes', () => {
  test.each(['/ping', '/status', '/audiobookshelf/ping', '/ping/'])('OPTIONS %s', async (path) => {
    const { app } = await appFor()
    const res = await app.request(path, { method: 'OPTIONS' })
    expect(res.status).toBe(200)
    expect(await res.text()).toBe('GET,HEAD')
    expect(res.headers.get('allow')).toBe('GET,HEAD')
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8')
    expect(res.headers.get('etag')).toBe('W/"8-ZRAf8oNBS3Bjb/SU2GYZCmbtmXg"')
    expect(res.headers.get('content-security-policy')).toBe("frame-ancestors 'self'")
    expect(res.headers.get('referrer-policy')).toBe('no-referrer')
  })

  test("with ROUTER_BASE_PATH='' routes live at the root: OPTIONS /ping answers, the prefixed path does not", async () => {
    const { app } = await appFor({ env: { ROUTER_BASE_PATH: '' } })
    const res = await app.request('/ping', { method: 'OPTIONS' })
    expect(res.status).toBe(200)
    expect(res.headers.get('allow')).toBe('GET,HEAD')
    expect(await res.text()).toBe('GET,HEAD')
    expect((await app.request('/audiobookshelf/ping', { method: 'OPTIONS' })).status).toBe(404)
  })

  test('OPTIONS on an unknown path is still the finalhandler 404', async () => {
    const { app } = await appFor()
    const res = await app.request('/nope', { method: 'OPTIONS' })
    expect(res.status).toBe(404)
    expect(await res.text()).toContain('Cannot OPTIONS /nope')
  })

  test('the CORS preflight answer (allowed origin) still wins over the implicit one', async () => {
    const { app } = await appFor({ env: { ALLOW_CORS: '1' } })
    const res = await app.request('/ping', { method: 'OPTIONS', headers: { origin: 'http://x' } })
    expect(await res.text()).toBe('OK')
    expect(res.headers.get('allow')).toBeNull()
  })
})
