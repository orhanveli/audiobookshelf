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

/** `GET /api/emails/settings` `settings`. `pass` is the SMTP password: shown only in the password input, as legacy. */
export interface EmailSettings {
  host: string | null
  port: number | string | null
  secure: boolean
  rejectUnauthorized: boolean
  user: string | null
  pass: string | null
  testAddress: string | null
  fromAddress: string | null
  ereaderDevices: EReaderDevice[]
  [extra: string]: unknown
}
