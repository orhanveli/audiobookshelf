import { join, normalize, resolve } from 'node:path'
import { toNumber } from './lib/legacy-utils'
import { APP_ROOT } from './services/admin/filesystem'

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
  /** CLIENT_DIST_PATH: the folder of the client build (absolute). */
  clientDistPath: string
  dbPath: string
  nusqlite3Path?: string
  sqliteCustomLibPath?: string
  ffmpegPath?: string
  ffprobePath?: string
  /** SKIP_BINARIES_CHECK=1: no ffmpeg/ffprobe lookup at start, the env paths must be set (legacy `BinaryManager.init`). */
  skipBinariesCheck: boolean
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
  /** USE_X_ACCEL: prefix for `X-Accel-Redirect` (legacy `global.XAccel`); any non-empty value switches it on. */
  xAccel?: string
  /**
   * Outbound request filter switches (legacy Server.js:86-115). `expProxySupport` (EXP_PROXY_SUPPORT=1) also sets `disabled`,
   * as legacy turns the filter off there; `whitelist` holds hostnames and is only read when the filter is not disabled.
   */
  ssrf: { disabled: boolean; whitelist: string[]; expProxySupport: boolean }
  /** PODCAST_DOWNLOAD_TIMEOUT ms for podcast feed requests (legacy `global.PodcastDownloadTimeout`). */
  podcastDownloadTimeout: number
  /** MAX_FAILED_EPISODE_CHECKS: failed feed checks in a row before auto download is turned off, 0 never (legacy `global.MaxFailedEpisodeChecks`). */
  maxFailedEpisodeChecks: number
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

// Legacy Server.js:86-115, same precedence: EXP_PROXY_SUPPORT, then DISABLE_SSRF_REQUEST_FILTER, then the whitelist.
function parseSsrf(env: Env): AppConfig['ssrf'] {
  if (env.EXP_PROXY_SUPPORT === '1') return { disabled: true, whitelist: [], expProxySupport: true }
  if (env.DISABLE_SSRF_REQUEST_FILTER === '1') return { disabled: true, whitelist: [], expProxySupport: false }
  const whitelist = env.SSRF_REQUEST_FILTER_WHITELIST?.length ? env.SSRF_REQUEST_FILTER_WHITELIST.split(',').map((host) => host.trim()) : []
  return { disabled: false, whitelist, expProxySupport: false }
}

const UNIX_SOCKET_PREFIX = 'unix/'

function parseUnixSocketPath(host: string | undefined): string | undefined {
  if (!host?.startsWith(UNIX_SOCKET_PREFIX)) return undefined
  const path = host.slice(UNIX_SOCKET_PREFIX.length)
  if (!path) throw new ConfigError('HOST', `"${host}" has no socket path after "${UNIX_SOCKET_PREFIX}"`)
  return path
}

const DEFAULT_DOWNLOAD_TIMEOUT = 30000

/** Legacy `toNumber(..., 30000)`, but a value that cannot be a timeout (not positive, not finite, such as `''`, `0`, `-1`) is the default too: it would abort every request or never time out. */
function parseDownloadTimeout(raw: string | undefined): number {
  const value = toNumber(raw, DEFAULT_DOWNLOAD_TIMEOUT)! // never null: the fallback is a number
  return Number.isFinite(value) && value > 0 ? value : DEFAULT_DOWNLOAD_TIMEOUT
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
    clientDistPath: env.CLIENT_DIST_PATH ? resolve(env.CLIENT_DIST_PATH) : join(APP_ROOT, 'client/dist'),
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
    skipBinariesCheck: env.SKIP_BINARIES_CHECK === '1',
    xAccel: opt(env.USE_X_ACCEL),
    ssrf: parseSsrf(env),
    podcastDownloadTimeout: parseDownloadTimeout(env.PODCAST_DOWNLOAD_TIMEOUT),
    maxFailedEpisodeChecks: toNumber(env.MAX_FAILED_EPISODE_CHECKS, 24)!, // never null: the fallback is a number
    backupPathOverride: opt(env.BACKUP_PATH)
  }
}
