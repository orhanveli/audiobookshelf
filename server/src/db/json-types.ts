// Shapes of the JSON columns, as legacy writes them. Rows from older versions can lack keys, so everything a legacy
// default fills in is optional here; read through `?.`/`||` like legacy does. Source of each: legacy/server/models.

/** `users.permissions` (legacy `User.getDefaultPermissionsForUserType`). */
export interface UserPermissions {
  download: boolean
  update: boolean
  delete: boolean
  upload: boolean
  createEreader: boolean
  accessAllLibraries: boolean
  accessAllTags: boolean
  accessExplicitContent: boolean
  selectedTagsNotAccessible: boolean
  librariesAccessible: string[]
  itemTagsSelected: string[]
}

/** `users.bookmarks` entry (legacy `AudioBookmarkObject`). */
export interface UserBookmark {
  libraryItemId: string
  title: string
  time: number
  createdAt: number
}

/** `users.extraData`. */
export interface UserExtraData {
  seriesHideFromContinueListening?: string[]
  /** The pre-UUID user id (JWTs minted before 2.3.0 carry it). */
  oldUserId?: string
  /** OpenID `sub` once the user is linked; null after an admin unlinked it (`UserController.unlinkFromOpenID`). */
  authOpenIDSub?: string | null
}

/** `libraries.settings` (legacy `Library.getDefaultLibrarySettingsForMediaType`): which keys exist depends on `mediaType` and on the DB's age. */
export interface LibrarySettings {
  coverAspectRatio?: number
  disableWatcher?: boolean
  autoScanCronExpression?: string | null
  markAsFinishedPercentComplete?: number | null
  markAsFinishedTimeRemaining?: number
  /** podcast libraries */
  podcastSearchRegion?: string
  /** book libraries */
  skipMatchingMediaWithAsin?: boolean
  skipMatchingMediaWithIsbn?: boolean
  audiobooksOnly?: boolean
  epubsAllowScriptedContent?: boolean
  hideSingleBookSeries?: boolean
  onlyShowLaterBooksInContinueSeries?: boolean
  metadataPrecedence?: string[]
}

/**
 * `settings.value`: a JSON object whose shape depends on `settings.key` (`server-settings`, `email-settings`, ...), so the
 * column type is only "an object". `SettingsService` reads it into the typed shapes (`ServerSettings`, `EmailSettings`).
 */
export type SettingsValue = object

/** An e-reader device in `email-settings.ereaderDevices` (legacy `EreaderDeviceObject`). */
export interface EreaderDevice {
  name: string
  email: string
  availabilityOption: 'adminOrUp' | 'userOrUp' | 'guestOrUp' | 'specificUsers'
  users?: string[]
}

/** `email-settings` (legacy `objects/settings/EmailSettings.js` `toJSON()`, keys in that order). `SettingsService` fills what an older row lacks, as legacy `construct()` does. */
export interface EmailSettings {
  id: 'email-settings'
  host: string | null
  port: number
  secure: boolean
  rejectUnauthorized: boolean
  user: string | null
  pass: string | null
  testAddress: string | null
  fromAddress: string | null
  ereaderDevices: EreaderDevice[]
}

/** A notification in `notification-settings.notifications` (legacy `objects/Notification.js` `toJSON()`). */
export interface Notification {
  id: string
  libraryId: string | null
  eventName: string
  urls: string[]
  titleTemplate: string
  bodyTemplate: string
  enabled: boolean
  type: string
  lastFiredAt: number | null
  lastAttemptFailed: boolean
  numConsecutiveFailedAttempts: number
  numTimesFired: number
  createdAt: number
}

/** `notification-settings` (legacy `objects/settings/NotificationSettings.js` `toJSON()`, keys in that order). */
export interface NotificationSettings {
  id: 'notification-settings'
  appriseType: string
  appriseApiUrl: string | null
  notifications: Notification[]
  maxFailedAttempts: number
  maxNotificationQueue: number
  notificationDelay: number
}

/** `FileMetadata` JSON inside `audioFiles`, `ebookFile` and `libraryFiles` (legacy `objects/metadata/FileMetadata.js`). */
export interface FileMetadataJson {
  filename: string
  ext: string
  path: string
  relPath: string
  size: number
  mtimeMs: number
  ctimeMs: number
  birthtimeMs: number
}

/** `chapters` entry of a book, an audio file or an episode. */
export interface ChapterObject {
  id: number
  start: number
  end: number
  title: string
}

/** Tags scraped from an audio file (legacy `AudioMetaTags.toJSON`: only the tags that are set). */
export type AudioMetaTagsJson = Partial<Record<string, string>>

/** `books.audioFiles` entry and `podcastEpisodes.audioFile` (legacy `AudioFile.toJSON`; Book.js `AudioFileObject`). */
export interface AudioFileObject {
  index: number
  ino: string
  metadata: FileMetadataJson
  addedAt: number
  updatedAt: number
  trackNumFromMeta: number | null
  discNumFromMeta: number | null
  trackNumFromFilename: number | null
  discNumFromFilename: number | null
  manuallyVerified: boolean
  exclude: boolean
  error: string | null
  format: string
  duration: number
  bitRate: number | null
  language: string | null
  codec: string | null
  timeBase: string
  channels: number
  channelLayout: string
  chapters: ChapterObject[]
  embeddedCoverArt: string | null
  metaTags: AudioMetaTagsJson
  mimeType: string
}

/** `books.ebookFile` (legacy `EBookFile.toJSON`). */
export interface EBookFileObject {
  ino: string
  metadata: FileMetadataJson
  ebookFormat: string
  addedAt: number
  updatedAt: number
}

/** `libraryItems.libraryFiles` entry as stored. Output adds `fileType` (legacy `LibraryFile.toJSON`); entries the scanner or `saveMetadataFile` wrote from a `LibraryFile` already carry it. */
export interface LibraryFileObject {
  ino: string
  metadata: FileMetadataJson
  isSupplementary?: boolean | null
  addedAt: number
  updatedAt: number
  fileType?: string
}

/** `libraryItems.extraData`. */
export interface LibraryItemExtraData {
  /** The pre-UUID library item id. */
  oldLibraryItemId?: string
}

/** `podcastEpisodes.extraData`. */
export interface PodcastEpisodeExtraData {
  /** The pre-UUID episode id. */
  oldEpisodeId?: string
  guid?: string
}

/** `mediaProgresses.extraData` (legacy `MediaProgress`). */
export interface MediaProgressExtraData {
  libraryItemId?: string
  /** 0..1 */
  progress?: number
}

/** `playbackSessions.extraData` (legacy `PlaybackSession.getFromOld`). */
export interface PlaybackSessionExtraData {
  libraryItemId?: string | null
}

/** `devices.extraData` (legacy `Device.getFromOld`: only the values the client sent). */
export interface DeviceExtraData {
  manufacturer?: string
  model?: string
  osName?: string
  osVersion?: string
  browserName?: string
}
