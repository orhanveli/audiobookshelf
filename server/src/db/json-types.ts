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
  /** OpenID `sub` once the user is linked. */
  authOpenIDSub?: string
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

/** `email-settings` (legacy `EmailSettings.toJSON`). Only what the login payload needs is read so far. */
export interface EmailSettings {
  ereaderDevices?: EreaderDevice[]
}
