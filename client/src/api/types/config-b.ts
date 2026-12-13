/** `GET /api/custom-metadata-providers` entry. */
export interface CustomMetadataProvider {
  id: string
  name: string
  url: string
  mediaType: string
  authHeaderValue?: string | null
}

/** `GET /api/feeds` entry (legacy `Feed.toOldJSON()`), the fields the RSS feeds page reads. */
export interface RssFeedFull {
  id: string
  slug: string
  entityType: string
  entityId: string
  feedUrl: string
  coverPath: string | null
  updatedAt: number | null
  meta: { title: string; preventIndexing?: boolean; ownerName?: string | null; ownerEmail?: string | null }
  episodes: { id: string; title: string; pubDate?: string | null }[]
}

/** `GET /api/backups` entry (legacy `Backup.toJSON()`). */
export interface Backup {
  id: string
  key: string | null
  path: string
  createdAt: number
  fileSize: number
  serverVersion: string | null
}

export interface BackupsResponse {
  backups?: Backup[]
  backupLocation?: string
  backupPathEnvSet?: boolean
}

/** Legacy `Notification.toJSON()`. `urls` are Apprise URLs and may carry service tokens: never logged. */
export interface AppNotification {
  id: string
  libraryId: string | null
  eventName: string
  urls: string[]
  titleTemplate: string
  bodyTemplate: string
  enabled: boolean
  type: string | null
  lastFiredAt?: number | null
  lastAttemptFailed?: boolean
  numConsecutiveFailedAttempts?: number
}

export interface NotificationSettings {
  appriseApiUrl: string | null
  maxNotificationQueue: number
  maxFailedAttempts: number
  notifications: AppNotification[]
}

export interface NotificationEvent {
  name: string
  requiresLibrary?: boolean
  description: string
  descriptionKey?: string
  variables?: string[]
  defaults: { title?: string; body?: string }
}

export interface NotificationData {
  events?: NotificationEvent[]
}

/** The create/update payload (legacy `newNotification`). */
export type NotificationForm = Pick<AppNotification, 'libraryId' | 'eventName' | 'urls' | 'titleTemplate' | 'bodyTemplate' | 'enabled' | 'type'> & { id?: string }

export type EReaderAvailability = 'adminOrUp' | 'userOrUp' | 'guestOrUp' | 'specificUsers'

/** Legacy e-reader device (`EmailSettings.ereaderDevices`). */
export interface EReaderDevice {
  name: string
  email: string
  availabilityOption?: EReaderAvailability | string
  users?: string[]
}

/** The SMTP fields. `pass` is the SMTP password: shown only in the password input, as legacy. */
export interface EmailFields {
  host: string | null
  port: number | string | null
  secure: boolean
  rejectUnauthorized: boolean
  user: string | null
  pass: string | null
  testAddress: string | null
  fromAddress: string | null
}

/** `GET /api/emails/settings` `settings`. */
export interface EmailSettings extends EmailFields {
  ereaderDevices: EReaderDevice[]
  [extra: string]: unknown
}

/** `GET /api/auth-settings`. `authOpenIDClientSecret` is shown in its input only, as legacy; never logged. */
export interface AuthSettings {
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
  authOpenIDTokenSigningAlgorithm: string | null
  authOpenIDButtonText: string | null
  authOpenIDAutoLaunch: boolean
  authOpenIDAutoRegister: boolean
  authOpenIDMatchExistingBy: string | null
  authOpenIDMobileRedirectURIs: string[]
  authOpenIDGroupClaim: string
  authOpenIDAdvancedPermsClaim: string
  authOpenIDSubfolderForRedirectURLs?: string
  authOpenIDSamplePermissions?: unknown
  [extra: string]: unknown
}

/** The fields of an issuer's `/.well-known/openid-configuration` that the page reads. */
export interface OpenIdConfig {
  issuer?: string
  authorization_endpoint?: string
  token_endpoint?: string
  userinfo_endpoint?: string
  end_session_endpoint?: string
  jwks_uri?: string
  id_token_signing_alg_values_supported?: unknown
}

/** `GET /api/me/listening-stats`, the fields the stats page reads. */
export interface MyListeningStats {
  totalTime: number
  days: Record<string, number>
  recentSessions?: { id: string; mediaMetadata?: { title?: string } | null; updatedAt: number; timeListening: number }[]
}

/** `GET /api/me/stats/year/:year`. */
export interface YearStats {
  numBooksFinished: number
  numBooksListened: number
  totalListeningTime: number
  totalListeningSessions: number
  finishedBooksWithCovers: string[]
  booksWithCovers: string[]
  topAuthors: { name: string; time: number }[]
  topGenres: { genre: string; time: number }[]
  mostListenedNarrator: { name: string; time: number } | null
  mostListenedMonth: { month: number; time: number } | null
}

/** `GET /api/stats/year/:year` (admin). */
export interface ServerYearStats {
  numBooksAdded: number
  numAuthorsAdded: number
  numListeningSessions: number
  totalBooksSize: number
  totalBooksAddedSize: number
  totalBooksDuration: number
  totalBooksAddedDuration: number
  booksAddedWithCovers: string[]
  topAuthors: { name: string }[]
  topNarrators: { name: string }[]
  topGenres: { genre: string }[]
}
