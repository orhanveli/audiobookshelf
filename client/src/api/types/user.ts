import type { PlaybackSession } from './playback-session'
import type { ServerSettings } from './server-settings'

export type UserType = 'root' | 'admin' | 'user' | 'guest'

export interface UserPermissions {
  download: boolean
  update: boolean
  delete: boolean
  upload: boolean
  createEreader?: boolean
  accessAllLibraries: boolean
  accessAllTags: boolean
  accessExplicitContent: boolean
  selectedTagsNotAccessible?: boolean
}

/** Legacy `MediaProgress.getOldMediaProgress()`. */
export interface MediaProgress {
  id: string
  userId: string
  libraryItemId: string
  episodeId: string | null
  mediaItemId: string
  mediaItemType: 'book' | 'podcastEpisode'
  duration: number
  progress: number
  currentTime: number
  isFinished: boolean
  hideFromContinueListening: boolean
  ebookLocation: string | null
  ebookProgress: number | null
  lastUpdate: number
  startedAt: number
  finishedAt: number | null
}

export interface AudioBookmark {
  libraryItemId: string
  title: string
  time: number
  createdAt: number
}

/** Legacy `User.toOldJSONForBrowser()`; `accessToken`/`refreshToken` only on `/login` and `/auth/refresh`. */
export interface User {
  id: string
  username: string
  email: string | null
  type: UserType
  token?: string | null
  accessToken?: string
  refreshToken?: string
  isOldToken?: boolean
  mediaProgress: MediaProgress[]
  seriesHideFromContinueListening: string[]
  bookmarks: AudioBookmark[]
  isActive: boolean
  isLocked: boolean
  lastSeen: number | null
  createdAt: number
  permissions: UserPermissions
  librariesAccessible: string[]
  itemTagsSelected: string[]
  hasOpenIDLink: boolean
}

export interface EReaderDevice {
  name: string
  email: string
  availabilityOption: 'adminOrUp' | 'userOrUp' | 'guestOrUp' | 'specificUsers'
  users?: string[]
}

/** Legacy `Auth.getUserLoginResponsePayload`: `/login`, `/api/authorize`, `/auth/refresh`. */
export interface AuthResponse {
  user: User
  userDefaultLibraryId: string | null
  serverSettings: ServerSettings
  ereaderDevices: EReaderDevice[]
  Source: string
}

/** Legacy `User.toJSONForPublic(sessions)`: `user_online`, `user_offline`, `user_stream_update`, socket `init`. */
export interface OnlineUser {
  id: string
  username: string
  type: UserType
  session: PlaybackSession | null
  lastSeen: number | null
  createdAt: number
}
