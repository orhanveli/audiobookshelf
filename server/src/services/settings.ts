import { eq } from 'drizzle-orm'
import { join } from 'node:path'
import type { AppConfig } from '../config'
import type { Db } from '../db'
import type { EmailSettings, NotificationSettings } from '../db/json-types'
import { settings, users } from '../db/schema'
import { logger, LogLevel } from '../lib/logger'
import { sanitize } from '../lib/sanitize'
import { SERVER_VERSION } from '../version'

const SETTINGS_KEY = 'server-settings'
// Legacy package.json buildNumber; legacy re-saves the row when it differs from the stored one.
const BUILD_NUMBER = 1
const BOOKSHELF_VIEW_STANDARD = 0
const BOOKSHELF_VIEW_DETAIL = 1
const LOG_LEVEL_TRACE = 0
const LOG_LEVEL_INFO = 2

/** Shape and key order of legacy `ServerSettings.toJSON()` (objects/settings/ServerSettings.js). */
export interface ServerSettings {
  id: 'server-settings'
  /** JWT secret, only used when JWT_SECRET_KEY is not set. Never send to clients. */
  tokenSecret: string | null
  scannerFindCovers: boolean
  scannerCoverProvider: string
  scannerParseSubtitle: boolean
  scannerPreferMatchedMetadata: boolean
  scannerDisableWatcher: boolean
  storeCoverWithItem: boolean
  storeMetadataWithItem: boolean
  metadataFileFormat: string
  rateLimitLoginRequests: number
  rateLimitLoginWindow: number
  allowIframe: boolean
  backupPath: string
  backupSchedule: string | false
  backupsToKeep: number
  maxBackupSize: number
  loggerDailyLogsToKeep: number
  loggerScannerLogsToKeep: number
  homeBookshelfView: number
  bookshelfView: number
  podcastEpisodeSchedule: string
  sortingIgnorePrefix: boolean
  sortingPrefixes: string[]
  chromecastEnabled: boolean
  dateFormat: string
  timeFormat: string
  language: string
  allowedOrigins: string[]
  logLevel: number
  version: string | null
  buildNumber: number
  authLoginCustomMessage: string | null
  authActiveAuthMethods: string[]
  authOpenIDIssuerURL: string | null
  authOpenIDAuthorizationURL: string | null
  authOpenIDTokenURL: string | null
  authOpenIDUserInfoURL: string | null
  authOpenIDJwksURL: string | null
  authOpenIDLogoutURL: string | null
  authOpenIDClientID: string | null
  authOpenIDClientSecret: string | null
  authOpenIDTokenSigningAlgorithm: string
  authOpenIDButtonText: string
  authOpenIDAutoLaunch: boolean
  authOpenIDAutoRegister: boolean
  authOpenIDMatchExistingBy: string | null
  authOpenIDMobileRedirectURIs: string[]
  authOpenIDGroupClaim: string
  authOpenIDAdvancedPermsClaim: string
  authOpenIDSubfolderForRedirectURLs?: string
}

type Stored = Record<string, any>

/** Legacy `ServerSettings.patchableSettingsKeys` (`objects/settings/ServerSettings.js:8-31`): what `PATCH /api/settings` may change. */
export const PATCHABLE_SETTINGS_KEYS: ReadonlySet<string> = new Set([
  'scannerParseSubtitle',
  'scannerFindCovers',
  'scannerCoverProvider',
  'scannerPreferMatchedMetadata',
  'scannerDisableWatcher',
  'storeCoverWithItem',
  'storeMetadataWithItem',
  'allowIframe',
  'allowedOrigins',
  'backupSchedule',
  'backupsToKeep',
  'maxBackupSize',
  'logLevel',
  'homeBookshelfView',
  'bookshelfView',
  'dateFormat',
  'timeFormat',
  'language',
  'chromecastEnabled',
  'sortingIgnorePrefix'
])

// `ServerSettings.toJSONForBrowser` drops these.
const HIDDEN_FROM_BROWSER = ['tokenSecret', 'authOpenIDClientID', 'authOpenIDClientSecret', 'authOpenIDMobileRedirectURIs', 'authOpenIDGroupClaim', 'authOpenIDAdvancedPermsClaim'] as const

// Legacy `Logger.getLogLevelString`.
const logLevelName = (level: unknown): string => Object.entries(LogLevel).find(([, n]) => n === level)?.[0] ?? 'UNKNOWN'

/** Legacy `new EmailSettings()` (`objects/settings/EmailSettings.js` constructor): what `Database.emailSettings` is when no row was saved. A fresh object per call. */
export const defaultEmailSettings = (): EmailSettings => ({
  id: 'email-settings',
  host: null,
  port: 465,
  secure: true,
  rejectUnauthorized: true,
  user: null,
  pass: null,
  testAddress: null,
  fromAddress: null,
  ereaderDevices: []
})

/** Legacy `new NotificationSettings()` (`objects/settings/NotificationSettings.js` constructor). A fresh object per call. */
export const defaultNotificationSettings = (): NotificationSettings => ({
  id: 'notification-settings',
  appriseType: 'api',
  appriseApiUrl: null,
  notifications: [],
  maxFailedAttempts: 5,
  maxNotificationQueue: 20,
  notificationDelay: 1000
})

/** Legacy `ServerSettings.isOpenIDAuthSettingsValid`. */
export const isOpenIDAuthSettingsValid = (s: ServerSettings): boolean => !!(s.authOpenIDIssuerURL && s.authOpenIDAuthorizationURL && s.authOpenIDTokenURL && s.authOpenIDUserInfoURL && s.authOpenIDJwksURL && s.authOpenIDClientID && s.authOpenIDClientSecret && s.authOpenIDTokenSigningAlgorithm)

/** Legacy `new ServerSettings()` with no stored row. */
function defaults(config: AppConfig, logLevel: number): ServerSettings {
  return {
    id: SETTINGS_KEY,
    tokenSecret: null,
    scannerFindCovers: false,
    scannerCoverProvider: 'google',
    scannerParseSubtitle: false,
    scannerPreferMatchedMetadata: false,
    scannerDisableWatcher: false,
    storeCoverWithItem: false,
    storeMetadataWithItem: false,
    metadataFileFormat: 'json',
    rateLimitLoginRequests: 10,
    rateLimitLoginWindow: 10 * 60 * 1000,
    allowIframe: false,
    backupPath: join(config.metadataPath, 'backups'),
    backupSchedule: false,
    backupsToKeep: 2,
    maxBackupSize: 1,
    loggerDailyLogsToKeep: 7,
    loggerScannerLogsToKeep: 2,
    homeBookshelfView: BOOKSHELF_VIEW_DETAIL,
    bookshelfView: BOOKSHELF_VIEW_DETAIL,
    podcastEpisodeSchedule: '0 * * * *',
    sortingIgnorePrefix: false,
    sortingPrefixes: ['the', 'a'],
    chromecastEnabled: false,
    dateFormat: 'MM/dd/yyyy',
    timeFormat: 'HH:mm',
    language: 'en-us',
    allowedOrigins: [],
    logLevel,
    version: SERVER_VERSION,
    buildNumber: BUILD_NUMBER,
    authLoginCustomMessage: null,
    authActiveAuthMethods: ['local'],
    authOpenIDIssuerURL: null,
    authOpenIDAuthorizationURL: null,
    authOpenIDTokenURL: null,
    authOpenIDUserInfoURL: null,
    authOpenIDJwksURL: null,
    authOpenIDLogoutURL: null,
    authOpenIDClientID: null,
    authOpenIDClientSecret: null,
    authOpenIDTokenSigningAlgorithm: 'RS256',
    authOpenIDButtonText: 'Login with OpenId',
    authOpenIDAutoLaunch: false,
    authOpenIDAutoRegister: false,
    authOpenIDMatchExistingBy: null,
    authOpenIDMobileRedirectURIs: ['audiobookshelf://oauth'],
    authOpenIDGroupClaim: '',
    authOpenIDAdvancedPermsClaim: ''
  }
}

/** Legacy `ServerSettings.construct(row)`: same fallbacks, same renamed-key migrations. */
function fromStored(s: Stored, config: AppConfig, logLevel: number): ServerSettings {
  const out: ServerSettings = {
    id: SETTINGS_KEY,
    tokenSecret: s.tokenSecret,
    scannerFindCovers: !!s.scannerFindCovers,
    scannerCoverProvider: s.scannerCoverProvider || 'google',
    scannerParseSubtitle: s.scannerParseSubtitle,
    scannerPreferMatchedMetadata: !!s.scannerPreferMatchedMetadata,
    scannerDisableWatcher: !!s.scannerDisableWatcher,
    storeCoverWithItem: !!s.storeCoverWithItem,
    storeMetadataWithItem: !!s.storeMetadataWithItem,
    metadataFileFormat: s.metadataFileFormat || 'json',
    rateLimitLoginRequests: !isNaN(s.rateLimitLoginRequests) ? Number(s.rateLimitLoginRequests) : 10,
    rateLimitLoginWindow: !isNaN(s.rateLimitLoginWindow) ? Number(s.rateLimitLoginWindow) : 10 * 60 * 1000,
    allowIframe: !!s.allowIframe,
    backupPath: s.backupPath || join(config.metadataPath, 'backups'),
    backupSchedule: s.backupSchedule || false,
    backupsToKeep: s.backupsToKeep || 2,
    maxBackupSize: s.maxBackupSize === 0 ? 0 : s.maxBackupSize || 1,
    loggerDailyLogsToKeep: s.loggerDailyLogsToKeep || 7,
    loggerScannerLogsToKeep: s.loggerScannerLogsToKeep || 2,
    homeBookshelfView: s.homeBookshelfView || BOOKSHELF_VIEW_STANDARD,
    bookshelfView: s.bookshelfView || BOOKSHELF_VIEW_STANDARD,
    // Not persisted by construct() in legacy: always the constructor default.
    podcastEpisodeSchedule: '0 * * * *',
    sortingIgnorePrefix: !!s.sortingIgnorePrefix,
    sortingPrefixes: s.sortingPrefixes || ['the'],
    chromecastEnabled: !!s.chromecastEnabled,
    dateFormat: s.dateFormat || 'MM/dd/yyyy',
    timeFormat: s.timeFormat || 'HH:mm',
    language: s.language || 'en-us',
    allowedOrigins: s.allowedOrigins || [],
    logLevel: s.logLevel || logLevel,
    version: s.version || null,
    buildNumber: s.buildNumber || 0,
    authLoginCustomMessage: sanitize(s.authLoginCustomMessage) || null,
    authActiveAuthMethods: s.authActiveAuthMethods || ['local'],
    authOpenIDIssuerURL: s.authOpenIDIssuerURL || null,
    authOpenIDAuthorizationURL: s.authOpenIDAuthorizationURL || null,
    authOpenIDTokenURL: s.authOpenIDTokenURL || null,
    authOpenIDUserInfoURL: s.authOpenIDUserInfoURL || null,
    authOpenIDJwksURL: s.authOpenIDJwksURL || null,
    authOpenIDLogoutURL: s.authOpenIDLogoutURL || null,
    authOpenIDClientID: s.authOpenIDClientID || null,
    authOpenIDClientSecret: s.authOpenIDClientSecret || null,
    authOpenIDTokenSigningAlgorithm: s.authOpenIDTokenSigningAlgorithm || 'RS256',
    authOpenIDButtonText: s.authOpenIDButtonText || 'Login with OpenId',
    authOpenIDAutoLaunch: !!s.authOpenIDAutoLaunch,
    authOpenIDAutoRegister: !!s.authOpenIDAutoRegister,
    authOpenIDMatchExistingBy: s.authOpenIDMatchExistingBy || null,
    authOpenIDMobileRedirectURIs: s.authOpenIDMobileRedirectURIs || ['audiobookshelf://oauth'],
    authOpenIDGroupClaim: s.authOpenIDGroupClaim || '',
    authOpenIDAdvancedPermsClaim: s.authOpenIDAdvancedPermsClaim || '',
    authOpenIDSubfolderForRedirectURLs: s.authOpenIDSubfolderForRedirectURLs
  }

  if (!Array.isArray(out.authActiveAuthMethods)) out.authActiveAuthMethods = ['local']
  if (out.authActiveAuthMethods.includes('openid') && !isOpenIDAuthSettingsValid(out)) {
    out.authActiveAuthMethods.splice(out.authActiveAuthMethods.indexOf('openid'), 1)
  }
  if (out.authActiveAuthMethods.length === 0) out.authActiveAuthMethods = ['local']

  // Legacy migrations of old rows.
  if (s.storeCoverWithBook != undefined) out.storeCoverWithItem = !!s.storeCoverWithBook // renamed in 2.0.0
  if (s.storeMetadataWithBook != undefined) out.storeMetadataWithItem = !!s.storeMetadataWithBook // renamed in 2.0.0
  if (s.homeBookshelfView == undefined) out.homeBookshelfView = s.bookshelfView // added in 2.1.3
  if (s.metadataFileFormat == undefined) out.metadataFileFormat = 'abs' // added in 2.2.21
  if (out.metadataFileFormat !== 'json') out.metadataFileFormat = 'json' // only json since 2.4.5

  // Env overrides live in legacy construct(), so they only apply when a row exists.
  if (config.backupPathOverride && out.backupPath !== config.backupPathOverride) out.backupPath = config.backupPathOverride
  if (config.allowIframe && !out.allowIframe) out.allowIframe = true

  return out
}

export class SettingsService {
  serverSettings!: ServerSettings
  private readonly db: Db
  private readonly config: AppConfig

  constructor({ db, config }: { db: Db; config: AppConfig }) {
    this.db = db
    this.config = config
  }

  /** Legacy `Database.emailSettings`: the `email-settings` row read like `new EmailSettings(row)` (`construct()`), the constructor defaults when there is none (`Setting.getOldSettings`). */
  async getEmailSettings(): Promise<EmailSettings> {
    const s = (await this.readRow('email-settings')) as Stored | null
    if (!s) return defaultEmailSettings()
    return {
      id: 'email-settings',
      host: s.host,
      port: s.port,
      secure: !!s.secure,
      // Added after v2.10.1: an older row lacks it and it defaults to true.
      rejectUnauthorized: s.rejectUnauthorized === undefined ? true : !!s.rejectUnauthorized,
      user: s.user,
      pass: s.pass,
      testAddress: s.testAddress,
      fromAddress: s.fromAddress,
      ereaderDevices: s.ereaderDevices?.map((d: object) => ({ ...d })) || []
    }
  }

  /** Legacy `Database.updateSetting(emailSettings)`: the row is `EmailSettings.toJSON()`, keys in that order. */
  async saveEmailSettings(value: EmailSettings): Promise<void> {
    const { id, host, port, secure, rejectUnauthorized, user, pass, testAddress, fromAddress, ereaderDevices } = value
    this.writeRow('email-settings', { id, host, port, secure, rejectUnauthorized, user, pass, testAddress, fromAddress, ereaderDevices: ereaderDevices.map((d) => ({ ...d })) })
  }

  /** Legacy `Database.notificationSettings`: the row read like `new NotificationSettings(row)` (and `new Notification(n)` per entry), the constructor defaults when there is none. */
  async getNotificationSettings(): Promise<NotificationSettings> {
    const s = (await this.readRow('notification-settings')) as Stored | null
    if (!s) return defaultNotificationSettings()
    return {
      id: 'notification-settings',
      appriseType: s.appriseType,
      appriseApiUrl: s.appriseApiUrl || null,
      notifications: ((s.notifications || []) as Stored[]).map((n) => ({
        id: n.id,
        libraryId: n.libraryId || null,
        eventName: n.eventName,
        urls: n.urls || [],
        titleTemplate: n.titleTemplate || '',
        bodyTemplate: n.bodyTemplate || '',
        enabled: !!n.enabled,
        type: n.type || 'info',
        lastFiredAt: n.lastFiredAt || null,
        lastAttemptFailed: !!n.lastAttemptFailed,
        numConsecutiveFailedAttempts: n.numConsecutiveFailedAttempts || 0,
        numTimesFired: n.numTimesFired || 0,
        createdAt: n.createdAt
      })),
      maxFailedAttempts: s.maxFailedAttempts || 5,
      maxNotificationQueue: s.maxNotificationQueue || 20,
      notificationDelay: s.notificationDelay || 1000
    }
  }

  /** Legacy `Database.updateSetting(notificationSettings)`: `NotificationSettings.toJSON()`, each notification `Notification.toJSON()`. */
  async saveNotificationSettings(value: NotificationSettings): Promise<void> {
    const { id, appriseType, appriseApiUrl, maxFailedAttempts, maxNotificationQueue, notificationDelay } = value
    const notifications = value.notifications.map((n) => ({
      id: n.id,
      libraryId: n.libraryId,
      eventName: n.eventName,
      urls: n.urls,
      titleTemplate: n.titleTemplate,
      bodyTemplate: n.bodyTemplate,
      enabled: n.enabled,
      type: n.type,
      lastFiredAt: n.lastFiredAt,
      lastAttemptFailed: n.lastAttemptFailed,
      numConsecutiveFailedAttempts: n.numConsecutiveFailedAttempts,
      numTimesFired: n.numTimesFired,
      createdAt: n.createdAt
    }))
    this.writeRow('notification-settings', { id, appriseType, appriseApiUrl, notifications, maxFailedAttempts, maxNotificationQueue, notificationDelay })
  }

  private async readRow(key: string): Promise<object | null> {
    const [row] = await this.db.select().from(settings).where(eq(settings.key, key)).limit(1)
    return row?.value ?? null
  }

  /** Legacy `Setting.updateSettingObj`: upsert `{ key: value.id, value }`. Immediate transaction (R10, PORTING step 6). */
  private writeRow(key: string, value: object): void {
    const now = new Date()
    this.db.transaction(
      (tx) => {
        tx.insert(settings)
          .values({ key, value, createdAt: now, updatedAt: now })
          .onConflictDoUpdate({ target: settings.key, set: { value, updatedAt: now } })
          .run()
      },
      { behavior: 'immediate' }
    )
  }

  async hasRootUser(): Promise<boolean> {
    const row = await this.db.select({ id: users.id }).from(users).where(eq(users.type, 'root')).limit(1)
    return row.length > 0
  }

  /** Read the `server-settings` row; create it on a fresh DB and record version upgrades, as legacy does at start. */
  async load(): Promise<void> {
    const logLevel = this.config.isDev ? LOG_LEVEL_TRACE : LOG_LEVEL_INFO
    const [row] = await this.db.select().from(settings).where(eq(settings.key, SETTINGS_KEY)).limit(1)
    const stored = row?.value as Stored | null | undefined // rows from old versions have no fixed shape; fromStored reads them tolerantly
    const loaded = stored ? fromStored(stored, this.config, logLevel) : defaults(this.config, logLevel)

    let dirty = !stored
    if (loaded.version !== SERVER_VERSION) {
      loaded.version = SERVER_VERSION
      loaded.buildNumber = BUILD_NUMBER
      dirty = true
    } else if (loaded.buildNumber !== BUILD_NUMBER) {
      loaded.buildNumber = BUILD_NUMBER
      dirty = true
    }
    this.serverSettings = loaded
    if (dirty) await this.save()
  }

  /**
   * Legacy `ServerSettings.update(payload)`: copies each patchable key whose value differs (`!==`, so an array always counts as
   * changed) as given, without type checks; true if any did. The logger reads `logLevel` per call, so a new level applies at once;
   * the change is logged like legacy's `Logger.setLogLevel`. The caller saves.
   */
  update(patch: Record<string, unknown>): boolean {
    const current = this.serverSettings as unknown as Record<string, unknown>
    let hasUpdates = false
    for (const key in patch) {
      if (!PATCHABLE_SETTINGS_KEYS.has(key) || current[key] === patch[key]) continue
      current[key] = patch[key]
      if (key === 'logLevel') logger.debug(`Set Log Level to ${logLevelName(patch[key])}`)
      hasUpdates = true
    }
    return hasUpdates
  }

  /** Legacy `ServerSettings.toJSONForBrowser()`: the settings without the secrets, plus the host's `timeZone` last. */
  toJSONForBrowser(): Record<string, unknown> {
    const json: Record<string, unknown> = { ...this.serverSettings }
    for (const key of HIDDEN_FROM_BROWSER) delete json[key]
    json.timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
    return json
  }

  async save(): Promise<void> {
    this.writeRow(SETTINGS_KEY, this.serverSettings)
  }
}
