import type { Library } from '@/api/types/library'
import type { LibraryItem, PodcastEpisode } from '@/api/types/library-item'
import type { Author, Collection, MediaItemShare, Playlist, PodcastEpisodeDownload, RssFeed, Series, Task } from '@/api/types/misc'
import type { EReaderDevice, MediaProgress, OnlineUser, User } from '@/api/types/user'
import type { NotificationSettings } from '@/api/types/config-b'

// The Socket.IO protocol of the legacy server, unchanged. Payloads are what legacy/server emits.

export interface SocketInitPayload {
  userId: string
  username: string
  /** Only for admins and up. */
  usersOnline?: OnlineUser[]
}

export interface UserItemProgressUpdate {
  id: string
  sessionId: string
  deviceDescription: string
  data: MediaProgress | null
}

export interface ServerLogEntry {
  timestamp: string
  source: string
  message: string
  levelName: string
  level: number
}

export interface CustomMetadataProvider {
  id: string
  name: string
  mediaType: string
  [extra: string]: unknown
}

export interface CoverSearchRequest {
  requestId: string
  title: string
  author?: string | null
  provider: string
  podcast?: boolean
}

export interface ServerToClientEvents {
  // layouts/default.vue
  init: (payload: SocketInitPayload) => void
  auth_failed: (payload: { message: string }) => void
  stream_open: (stream: Record<string, unknown>) => void
  stream_closed: (streamId: string) => void
  stream_progress: (data: { stream: string; chunks: unknown[]; numSegments: number; percent: string }) => void
  stream_ready: () => void
  stream_reset: (payload: { startTime: number; streamId: string }) => void
  /** Legacy server sends `error`; the legacy client read `errorMessage`. */
  stream_error: (payload: { id: string; error: string }) => void
  library_added: (library: Library) => void
  library_updated: (library: Library) => void
  library_removed: (library: Library) => void
  item_added: (item: LibraryItem) => void
  item_updated: (item: LibraryItem) => void
  item_removed: (item: LibraryItem) => void
  items_added: (items: LibraryItem[]) => void
  items_updated: (items: LibraryItem[]) => void
  user_updated: (user: User) => void
  user_online: (user: OnlineUser) => void
  user_offline: (user: OnlineUser) => void
  user_stream_update: (user: OnlineUser) => void
  user_session_closed: (sessionId: string) => void
  user_item_progress_updated: (payload: UserItemProgressUpdate) => void
  collection_added: (collection: Collection) => void
  collection_updated: (collection: Collection) => void
  collection_removed: (collection: Collection) => void
  series_removed: (payload: { id: string; libraryId: string }) => void
  playlist_added: (playlist: Playlist) => void
  playlist_updated: (playlist: Playlist) => void
  playlist_removed: (playlist: Playlist) => void
  task_started: (task: Task) => void
  task_finished: (task: Task) => void
  metadata_embed_queue_update: (payload: { libraryItemId: string; queued: boolean }) => void
  track_started: (payload: { libraryItemId: string; ino: string }) => void
  track_progress: (payload: { libraryItemId: string; ino: string; progress: number }) => void
  track_finished: (payload: { libraryItemId: string; ino: string }) => void
  task_progress: (payload: { libraryItemId: string; progress: number }) => void
  'ereader-devices-updated': (payload: { ereaderDevices: EReaderDevice[] }) => void
  backup_applied: () => void
  batch_quickmatch_complete: (result: { success: boolean; updates: number; unmatched: number }) => void
  admin_message: (message: string) => void
  custom_metadata_provider_added: (provider: CustomMetadataProvider) => void
  custom_metadata_provider_removed: (provider: CustomMetadataProvider) => void
  // component listeners ($root.socket.on)
  author_added: (author: Author) => void
  author_updated: (author: Author) => void
  author_removed: (author: Pick<Author, 'id' | 'libraryId'> & Partial<Author>) => void
  series_updated: (series: Series) => void
  episode_added: (episode: PodcastEpisode & { libraryItem?: LibraryItem }) => void
  episode_download_queued: (download: PodcastEpisodeDownload) => void
  episode_download_started: (download: PodcastEpisodeDownload) => void
  episode_download_finished: (download: PodcastEpisodeDownload) => void
  episode_download_queue_cleared: (libraryItemId: string) => void
  rss_feed_open: (feed: RssFeed) => void
  rss_feed_closed: (feed: RssFeed) => void
  share_open: (share: MediaItemShare) => void
  share_closed: (share: MediaItemShare) => void
  user_added: (user: User) => void
  user_removed: (user: User) => void
  notifications_updated: (settings: NotificationSettings) => void
  log: (entry: ServerLogEntry) => void
  cover_search_result: (payload: { requestId: string; provider: string; covers: string[]; total: number }) => void
  cover_search_complete: (payload: { requestId: string }) => void
  cover_search_error: (payload: { requestId?: string; error: string }) => void
  cover_search_provider_error: (payload: { requestId: string; provider: string; error: string }) => void
  cover_search_cancelled: (payload: { requestId: string }) => void
}

/** Every `socket.emit` of the legacy client. */
export interface ClientToServerEvents {
  auth: (token: string) => void
  cancel_scan: (libraryId: string) => void
  search_covers: (request: CoverSearchRequest) => void
  cancel_cover_search: (requestId: string) => void
  set_log_listener: (logLevel: number) => void
  remove_log_listener: () => void
}
