import { describe, expect, test } from 'bun:test'
import { join, resolve } from 'node:path'
import { ConfigError, loadConfig } from '../src/config'
import { SERVER_VERSION } from '../src/version'

describe('loadConfig defaults', () => {
  // Every AppConfig field with an empty environment; toEqual ignores undefined, so the optional ones are checked below.
  test('every field', () => {
    const c = loadConfig({})
    expect(c).toEqual({
      port: 3333,
      configPath: resolve('config'),
      metadataPath: resolve('metadata'),
      routerBasePath: '/audiobookshelf',
      clientDistPath: resolve(import.meta.dir, '../../client/dist'),
      dbPath: join(resolve('config'), 'absdatabase.sqlite'),
      accessTokenExpiry: 3600,
      refreshTokenExpiry: 2592000,
      refreshTokenGracePeriod: 600,
      rateLimitAuth: { windowMs: 600000, max: 40, message: 'Too many authentication requests' },
      sqlitePragmas: {},
      source: 'debian',
      allowIframe: false,
      allowCors: false,
      isDev: false,
      skipBinariesCheck: false,
      ssrf: { disabled: false, whitelist: [], expProxySupport: false },
      podcastDownloadTimeout: 30000,
      maxFailedEpisodeChecks: 24
    })
    for (const key of ['host', 'nusqlite3Path', 'sqliteCustomLibPath', 'ffmpegPath', 'ffprobePath', 'jwtSecretKey', 'xAccel', 'backupPathOverride'] as const) {
      expect([key, c[key]]).toEqual([key, undefined])
    }
  })
})

describe('empty-string envs', () => {
  test('are treated as unset, except ROUTER_BASE_PATH (serve from root)', () => {
    const c = loadConfig({
      PORT: '', HOST: '', CONFIG_PATH: '', METADATA_PATH: '', NUSQLITE3_PATH: '', SQLITE_CUSTOM_LIB_PATH: '', FFMPEG_PATH: '',
      FFPROBE_PATH: '', JWT_SECRET_KEY: '', USE_X_ACCEL: '', DISABLE_SSRF_REQUEST_FILTER: '', SSRF_REQUEST_FILTER_WHITELIST: '', EXP_PROXY_SUPPORT: '', ACCESS_TOKEN_EXPIRY: '', REFRESH_TOKEN_EXPIRY: '', REFRESH_TOKEN_GRACE_PERIOD: '', RATE_LIMIT_AUTH_MAX: '', RATE_LIMIT_AUTH_WINDOW: '', RATE_LIMIT_AUTH_MESSAGE: '', SOURCE: '', ALLOW_IFRAME: '', BACKUP_PATH: '', CLIENT_DIST_PATH: ''
    })
    expect(c).toEqual(loadConfig({}))
  })
  test('SQLITE_* pragmas keep an empty string (legacy checks for undefined only)', () => {
    expect(loadConfig({ SQLITE_MMAP_SIZE: '' }).sqlitePragmas).toEqual({ mmap_size: '' })
  })
})

test('CLIENT_DIST_PATH is made absolute', () => {
  expect(loadConfig({ CLIENT_DIST_PATH: '/srv/client/' }).clientDistPath).toBe('/srv/client')
  expect(loadConfig({ CLIENT_DIST_PATH: 'client' }).clientDistPath).toBe(resolve('client'))
})

describe('ROUTER_BASE_PATH (legacy normalizeBasePath)', () => {
  const norm = (v: string) => loadConfig({ ROUTER_BASE_PATH: v }).routerBasePath
  test.each([
    ['', ''],
    ['/', ''],
    ['   ', ''],
    ['abs/', '/abs'],
    ['/abs/', '/abs'],
    ['/abs', '/abs'],
    ['  abs  ', '/abs']
  ])('%j -> %j', (input, expected) => expect(norm(input)).toBe(expected))
})

describe('numbers', () => {
  test('invalid token expiry falls back like legacy parseInt || default', () => {
    const c = loadConfig({ ACCESS_TOKEN_EXPIRY: 'abc', REFRESH_TOKEN_EXPIRY: '0' })
    expect(c.accessTokenExpiry).toBe(3600)
    expect(c.refreshTokenExpiry).toBe(2592000)
  })
  test('valid token expiry', () => expect(loadConfig({ ACCESS_TOKEN_EXPIRY: '60' }).accessTokenExpiry).toBe(60))
  // Legacy TokenManager: parseInt(env) || default. parseInt keeps a sign and stops at the first non-digit.
  test.each([
    ['', 3600],
    ['  ', 3600],
    ['abc', 3600],
    ['0', 3600],
    ['-0', 3600],
    ['-5', -5],
    ['-1', -1],
    ['12abc', 12],
    ['1.9', 1],
    [' 7', 7],
    ['1e3', 1]
  ])('ACCESS_TOKEN_EXPIRY=%j -> %j', (raw, expected) => expect(loadConfig({ ACCESS_TOKEN_EXPIRY: raw }).accessTokenExpiry).toBe(expected))
  test.each([
    ['', 2592000],
    ['abc', 2592000],
    ['-5', -5],
    ['30', 30]
  ])('REFRESH_TOKEN_EXPIRY=%j -> %j', (raw, expected) => expect(loadConfig({ REFRESH_TOKEN_EXPIRY: raw }).refreshTokenExpiry).toBe(expected))
  test.each(['-1', '1.5', '65536', ' x', '1e2x'])('PORT=%j throws ConfigError', (raw) => expect(() => loadConfig({ PORT: raw })).toThrow(ConfigError))
  test.each([
    ['0', 0],
    ['80', 80],
    ['65535', 65535]
  ])('PORT=%j -> %j', (raw, expected) => expect(loadConfig({ PORT: raw }).port).toBe(expected))
  test('invalid PORT throws ConfigError naming PORT', () => {
    expect(() => loadConfig({ PORT: 'abc' })).toThrow(ConfigError)
    expect(() => loadConfig({ PORT: 'abc' })).toThrow(/PORT/)
  })
  test('PORT out of range throws', () => expect(() => loadConfig({ PORT: '70000' })).toThrow(/PORT/))
})

describe('other env', () => {
  test('passthrough', () => {
    const c = loadConfig({
      HOST: '0.0.0.0', CONFIG_PATH: '/data/config', METADATA_PATH: '/data/meta', SOURCE: 'docker',
      ALLOW_IFRAME: '1', BACKUP_PATH: '/data/bk', SQLITE_CUSTOM_LIB_PATH: '/x/lib.so', NUSQLITE3_PATH: '/n.so',
      FFMPEG_PATH: '/ff', FFPROBE_PATH: '/fp', JWT_SECRET_KEY: 's',
      SQLITE_MMAP_SIZE: '1', SQLITE_CACHE_SIZE: '2', SQLITE_TEMP_STORE: '3'
    })
    expect(c).toMatchObject({
      host: '0.0.0.0', configPath: '/data/config', metadataPath: '/data/meta', source: 'docker',
      allowIframe: true, backupPathOverride: '/data/bk', sqliteCustomLibPath: '/x/lib.so', nusqlite3Path: '/n.so',
      ffmpegPath: '/ff', ffprobePath: '/fp', jwtSecretKey: 's', dbPath: '/data/config/absdatabase.sqlite',
      sqlitePragmas: { mmap_size: '1', cache_size: '2', temp_store: '3' }
    })
  })
  test('empty BACKUP_PATH is unset', () => expect(loadConfig({ BACKUP_PATH: '' }).backupPathOverride).toBeUndefined())
  test('version', () => expect(SERVER_VERSION).toBe('2.39.0'))
})

describe('SKIP_BINARIES_CHECK', () => {
  test.each([
    ['1', true],
    ['0', false],
    ['true', false], // legacy BinaryManager.init: process.env.SKIP_BINARIES_CHECK === '1'
    ['', false]
  ])('SKIP_BINARIES_CHECK=%j -> %j', (raw, expected) => expect(loadConfig({ SKIP_BINARIES_CHECK: raw }).skipBinariesCheck).toBe(expected))
})

describe('ALLOW_CORS and NODE_ENV', () => {
  test.each([
    ['1', true],
    ['0', false],
    ['true', false], // legacy: process.env.ALLOW_CORS === '1'
    ['', false]
  ])('ALLOW_CORS=%j -> %j', (raw, expected) => expect(loadConfig({ ALLOW_CORS: raw }).allowCors).toBe(expected))

  // Legacy index.js: NODE_ENV = NODE_ENV || 'production'; Logger.isDev = NODE_ENV !== 'production'.
  test.each([
    [undefined, false],
    ['', false],
    ['production', false],
    ['development', true],
    ['test', true]
  ])('NODE_ENV=%j -> isDev %j', (raw, expected) => expect(loadConfig({ NODE_ENV: raw }).isDev).toBe(expected))
})

describe('HOST=unix/<path> (legacy unix socket listening)', () => {
  test('is split into a socket path, host stays as given', () => {
    const c = loadConfig({ HOST: 'unix//run/abs.sock' })
    expect(c.unixSocketPath).toBe('/run/abs.sock')
    expect(c.host).toBe('unix//run/abs.sock')
  })
  test('relative socket path', () => expect(loadConfig({ HOST: 'unix/abs.sock' }).unixSocketPath).toBe('abs.sock'))
  test('a normal host or none is not a socket', () => {
    expect(loadConfig({ HOST: '0.0.0.0' }).unixSocketPath).toBeUndefined()
    expect(loadConfig({ HOST: '::1' }).unixSocketPath).toBeUndefined()
    expect(loadConfig({}).unixSocketPath).toBeUndefined()
  })
  test('the prefix is case sensitive, like legacy startsWith', () => expect(loadConfig({ HOST: 'UNIX/x' }).unixSocketPath).toBeUndefined())
  test('an empty path throws ConfigError naming HOST', () => {
    expect(() => loadConfig({ HOST: 'unix/' })).toThrow(ConfigError)
    expect(() => loadConfig({ HOST: 'unix/' })).toThrow(/HOST/)
  })
})

describe('token and rate limit envs (legacy parseInt-or-default)', () => {
  test('REFRESH_TOKEN_GRACE_PERIOD: positive int, else 600 (NaN and 0 fall back)', () => {
    expect(loadConfig({ REFRESH_TOKEN_GRACE_PERIOD: '30' }).refreshTokenGracePeriod).toBe(30)
    expect(loadConfig({ REFRESH_TOKEN_GRACE_PERIOD: 'abc' }).refreshTokenGracePeriod).toBe(600)
    expect(loadConfig({ REFRESH_TOKEN_GRACE_PERIOD: '0' }).refreshTokenGracePeriod).toBe(600)
  })
  test('RATE_LIMIT_AUTH_*: only values > 0 override, "0" max disables, message override', () => {
    expect(loadConfig({ RATE_LIMIT_AUTH_MAX: '5', RATE_LIMIT_AUTH_WINDOW: '1000', RATE_LIMIT_AUTH_MESSAGE: 'no' }).rateLimitAuth).toEqual({ windowMs: 1000, max: 5, message: 'no' })
    expect(loadConfig({ RATE_LIMIT_AUTH_MAX: '-3', RATE_LIMIT_AUTH_WINDOW: 'x' }).rateLimitAuth).toEqual({ windowMs: 600000, max: 40, message: 'Too many authentication requests' })
    expect(loadConfig({ RATE_LIMIT_AUTH_MAX: '0' }).rateLimitAuth.max).toBe(0)
  })
})

describe('loadConfig path normalisation (legacy Server.js: Path.normalize on both)', () => {
  test.each([
    ['./config', 'config'],
    ['/data//config/../config', '/data/config'],
    ['/data/config/', '/data/config/'],
    ['a/./b', 'a/b']
  ])('CONFIG_PATH %p is %p', (raw, expected) => {
    const c = loadConfig({ CONFIG_PATH: raw })
    expect(c.configPath).toBe(expected)
    expect(c.dbPath).toBe(join(expected, 'absdatabase.sqlite'))
  })

  test.each([
    ['./metadata', 'metadata'],
    ['/data/meta/./items/..', '/data/meta']
  ])('METADATA_PATH %p is %p (DB-stored paths are built from it, so ./x and x must not both exist)', (raw, expected) => {
    expect(loadConfig({ METADATA_PATH: raw }).metadataPath).toBe(expected)
  })
})

describe('USE_X_ACCEL', () => {
  test('is the prefix as given; unset or empty is off (legacy checks truthiness)', () => {
    expect(loadConfig({ USE_X_ACCEL: '/protected' }).xAccel).toBe('/protected')
    expect(loadConfig({}).xAccel).toBeUndefined()
    expect(loadConfig({ USE_X_ACCEL: '' }).xAccel).toBeUndefined()
  })
})

describe('outbound request filter envs (legacy Server.js:86-115)', () => {
  test.each([
    [{}, { disabled: false, whitelist: [], expProxySupport: false }],
    [{ DISABLE_SSRF_REQUEST_FILTER: '1' }, { disabled: true, whitelist: [], expProxySupport: false }],
    [{ DISABLE_SSRF_REQUEST_FILTER: 'true' }, { disabled: false, whitelist: [], expProxySupport: false }],
    [{ SSRF_REQUEST_FILTER_WHITELIST: 'localhost, 192.168.1.5 ,abs.lan' }, { disabled: false, whitelist: ['localhost', '192.168.1.5', 'abs.lan'], expProxySupport: false }],
    [{ SSRF_REQUEST_FILTER_WHITELIST: '' }, { disabled: false, whitelist: [], expProxySupport: false }],
    // EXP_PROXY_SUPPORT wins and turns the filter off; DISABLE wins over the whitelist.
    [{ EXP_PROXY_SUPPORT: '1', SSRF_REQUEST_FILTER_WHITELIST: 'a' }, { disabled: true, whitelist: [], expProxySupport: true }],
    [{ DISABLE_SSRF_REQUEST_FILTER: '1', SSRF_REQUEST_FILTER_WHITELIST: 'a' }, { disabled: true, whitelist: [], expProxySupport: false }],
    [{ EXP_PROXY_SUPPORT: '0' }, { disabled: false, whitelist: [], expProxySupport: false }]
  ])('%j', (env, expected) => expect(loadConfig(env).ssrf).toEqual(expected))
})

describe('PODCAST_DOWNLOAD_TIMEOUT (legacy toNumber; non-positive or invalid is the 30000 default)', () => {
  test.each([
    [undefined, 30000],
    ['5000', 5000],
    ['abc', 30000],
    ['', 30000],
    ['1e3', 1000],
    ['-1', 30000],
    ['0', 30000],
    ['Infinity', 30000]
  ])('%j -> %d', (raw, expected) => expect(loadConfig({ PODCAST_DOWNLOAD_TIMEOUT: raw }).podcastDownloadTimeout).toBe(expected))
})

describe('MAX_FAILED_EPISODE_CHECKS (legacy toNumber: 0 and the empty string never disable)', () => {
  test.each([
    [undefined, 24],
    ['abc', 24],
    ['0', 0],
    ['', 0]
  ])('%j -> %d', (raw, expected) => expect(loadConfig({ MAX_FAILED_EPISODE_CHECKS: raw }).maxFailedEpisodeChecks).toBe(expected))
})
