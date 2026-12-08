import { join, normalize, resolve } from 'node:path'

export class ConfigError extends Error {
  constructor(
    readonly variable: string,
    message: string
  ) {
    super(`${variable}: ${message}`)
    this.name = 'ConfigError'
  }
}

export interface AppConfig {
  port: number
  host?: string
  /** Socket path when HOST is `unix/<path>` (legacy Server.js); `host` keeps the raw value. */
  unixSocketPath?: string
  configPath: string
  metadataPath: string
  routerBasePath: string
  dbPath: string
  nusqlite3Path?: string
  sqliteCustomLibPath?: string
  ffmpegPath?: string
  ffprobePath?: string
  jwtSecretKey?: string
  accessTokenExpiry: number
  refreshTokenExpiry: number
  /** Seconds a rotated refresh token keeps working (REFRESH_TOKEN_GRACE_PERIOD, legacy TokenManager). */
  refreshTokenGracePeriod: number
  /** Login rate limit (legacy RateLimiterFactory). `max` 0 means disabled (RATE_LIMIT_AUTH_MAX=0). */
  rateLimitAuth: { windowMs: number; max: number; message: string }
  sqlitePragmas: { mmap_size?: string; cache_size?: string; temp_store?: string }
  source: string
  allowIframe: boolean
  /** ALLOW_CORS=1: reflect every Origin (legacy `global.AllowCors`). */
  allowCors: boolean
  /** Legacy `Logger.isDev`: NODE_ENV (default production, as in legacy index.js) is not `production`. */
  isDev: boolean
  /** BACKUP_PATH env; overrides the stored backupPath when a settings row exists (legacy ServerSettings.construct). */
  backupPathOverride?: string
}

type Env = Record<string, string | undefined>

/** Normalize to '' (root) or '/segment' with no trailing slash. Ported from legacy/server/Server.js. */
function normalizeBasePath(basePath: string | null | undefined): string {
  if (!basePath) return ''
  const trimmed = basePath.trim()
  if (!trimmed || trimmed === '/') return ''
  const withLeadingSlash = trimmed.startsWith('/') ? trimmed : `/${trimmed}`
  return withLeadingSlash.endsWith('/') ? withLeadingSlash.slice(0, -1) : withLeadingSlash
}

function parsePort(raw: string | undefined): number {
  if (raw === undefined || raw === '') return 3333
  const port = Number(raw)
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new ConfigError('PORT', `invalid port "${raw}"`)
  return port
}

// Legacy TokenManager: parseInt(env) || default (NaN and 0 fall back).
const intOr = (raw: string | undefined, fallback: number): number => parseInt(raw ?? '', 10) || fallback

// Empty string counts as unset for optional paths.
const opt = (raw: string | undefined): string | undefined => raw || undefined

// Legacy RateLimiterFactory.getLimiterConfig: only values > 0 override the defaults; the literal "0" disables.
function parseRateLimit(env: Env): AppConfig['rateLimitAuth'] {
  if (env.RATE_LIMIT_AUTH_MAX === '0') return { windowMs: 600_000, max: 0, message: '' }
  const positive = (raw: string | undefined, fallback: number) => {
    const n = parseInt(raw ?? '', 10)
    return n > 0 ? n : fallback
  }
  return {
    windowMs: positive(env.RATE_LIMIT_AUTH_WINDOW, 10 * 60 * 1000),
    max: positive(env.RATE_LIMIT_AUTH_MAX, 40),
    message: env.RATE_LIMIT_AUTH_MESSAGE || 'Too many authentication requests'
  }
}

const UNIX_SOCKET_PREFIX = 'unix/'

function parseUnixSocketPath(host: string | undefined): string | undefined {
  if (!host?.startsWith(UNIX_SOCKET_PREFIX)) return undefined
  const path = host.slice(UNIX_SOCKET_PREFIX.length)
  if (!path) throw new ConfigError('HOST', `"${host}" has no socket path after "${UNIX_SOCKET_PREFIX}"`)
  return path
}

export function loadConfig(env: Env): AppConfig {
  // `Path.normalize` like legacy Server.js: DB-stored paths are built from these, `./metadata/x` and `metadata/x` must not both occur.
  const configPath = env.CONFIG_PATH ? normalize(env.CONFIG_PATH) : resolve('config')
  const sqlitePragmas: AppConfig['sqlitePragmas'] = {}
  if (env.SQLITE_MMAP_SIZE !== undefined) sqlitePragmas.mmap_size = env.SQLITE_MMAP_SIZE
  if (env.SQLITE_CACHE_SIZE !== undefined) sqlitePragmas.cache_size = env.SQLITE_CACHE_SIZE
  if (env.SQLITE_TEMP_STORE !== undefined) sqlitePragmas.temp_store = env.SQLITE_TEMP_STORE

  const host = opt(env.HOST)
  return {
    port: parsePort(env.PORT),
    host,
    unixSocketPath: parseUnixSocketPath(host),
    configPath,
    metadataPath: env.METADATA_PATH ? normalize(env.METADATA_PATH) : resolve('metadata'),
    // `??` like legacy: an explicit empty string means "serve from root".
    routerBasePath: normalizeBasePath(env.ROUTER_BASE_PATH ?? '/audiobookshelf'),
    dbPath: join(configPath, 'absdatabase.sqlite'),
    nusqlite3Path: opt(env.NUSQLITE3_PATH),
    sqliteCustomLibPath: opt(env.SQLITE_CUSTOM_LIB_PATH),
    ffmpegPath: opt(env.FFMPEG_PATH),
    ffprobePath: opt(env.FFPROBE_PATH),
    jwtSecretKey: opt(env.JWT_SECRET_KEY),
    accessTokenExpiry: intOr(env.ACCESS_TOKEN_EXPIRY, 3600),
    refreshTokenExpiry: intOr(env.REFRESH_TOKEN_EXPIRY, 2592000),
    refreshTokenGracePeriod: intOr(env.REFRESH_TOKEN_GRACE_PERIOD, 600),
    rateLimitAuth: parseRateLimit(env),
    sqlitePragmas,
    source: env.SOURCE || 'debian',
    allowIframe: env.ALLOW_IFRAME === '1',
    allowCors: env.ALLOW_CORS === '1',
    isDev: (env.NODE_ENV || 'production') !== 'production',
    backupPathOverride: opt(env.BACKUP_PATH)
  }
}
