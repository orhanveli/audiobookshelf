import { describe, expect, test } from 'bun:test'
import { ConfigError, loadConfig } from '../src/config'
import { SERVER_VERSION } from '../src/version'

describe('loadConfig defaults', () => {
  const c = loadConfig({})
  test('values', () => {
    expect(c.port).toBe(3333)
    expect(c.routerBasePath).toBe('/audiobookshelf')
    expect(c.accessTokenExpiry).toBe(3600)
    expect(c.refreshTokenExpiry).toBe(2592000)
    expect(c.dbPath.endsWith('config/absdatabase.sqlite')).toBe(true)
    expect(c.sqliteCustomLibPath).toBeUndefined()
    expect(c.source).toBe('debian')
    expect(c.allowIframe).toBe(false)
    expect(c.backupPathOverride).toBeUndefined()
    expect(c.sqlitePragmas).toEqual({})
  })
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
