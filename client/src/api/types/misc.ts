import type { AudioFile, LibraryItem, PodcastEpisode } from './library-item'

export interface Author {
  id: string
  asin: string | null
  name: string
  description: string | null
  imagePath: string | null
  libraryId: string
  addedAt: number
  updatedAt: number
  numBooks?: number
}

export interface Series {
  id: string
  name: string
  nameIgnorePrefix?: string
  description: string | null
  addedAt: number
  updatedAt: number
  libraryId: string
}

export interface Collection {
  id: string
  libraryId: string
  name: string
  description: string | null
  books: LibraryItem[]
  lastUpdate: number
  createdAt: number
  rssFeed?: RssFeed | null
}

export interface PlaylistItem {
  libraryItemId: string
  episodeId: string | null
  libraryItem?: LibraryItem
  episode?: PodcastEpisode
}

export interface Playlist {
  id: string
  libraryId: string
  userId: string
  name: string
  description: string | null
  coverPath: string | null
  items: PlaylistItem[]
  lastUpdate: number
  createdAt: number
}

/** What the playlists modal adds (legacy `globals.selectedPlaylistItems`). */
export interface PlaylistItemRef {
  libraryItem: LibraryItem
  episode?: PodcastEpisode | null
}

/** Legacy `Feed.toOldJSONMinified()` (`rss_feed_open` / `rss_feed_closed`). */
export interface RssFeed {
  id: string
  entityType: string
  entityId: string
  feedUrl: string
  meta?: Record<string, unknown>
}

/** What the RSS feed modal opens a feed for (legacy `globals.rssFeedEntity`). */
export interface RssFeedEntity {
  id: string
  name: string
  /** The `/api/feeds/<type>/<id>/open` segment. */
  type: 'item' | 'collection' | 'series'
  feed?: RssFeed | null
  hasEpisodesWithoutPubDate?: boolean
}

/** Legacy `MediaItemShare.toJSONForClient()`. */
export interface MediaItemShare {
  id: string
  mediaItemId: string
  mediaItemType: string
  slug: string
  expiresAt: string | null
  createdAt: string
  updatedAt: string
  isDownloadable: boolean
  [extra: string]: unknown
}

export interface TaskString {
  text: string
  key?: string
  subs?: (string | number)[]
}

/** Legacy `Task.toJSON()`. */
export interface Task {
  id: string
  action: string
  data: { libraryItemId?: string; libraryId?: string; [extra: string]: unknown } | null
  title: string
  titleKey?: string | null
  titleSubs?: (string | number)[] | null
  description: string
  descriptionKey?: string | null
  descriptionSubs?: (string | number)[] | null
  error: string | null
  errorKey?: string | null
  errorSubs?: (string | number)[] | null
  showSuccess: boolean
  isFailed: boolean
  isFinished: boolean
  startedAt: number
  finishedAt: number | null
}

export interface TasksResponse {
  tasks: Task[]
  queuedEmbedLIds: string[]
}

export interface MetadataProvider {
  value: string
  text: string
}

/** `GET /api/search/providers` `providers`. */
export interface SearchProviders {
  books: MetadataProvider[]
  booksCovers: MetadataProvider[]
  podcasts: MetadataProvider[]
}

export interface PodcastEpisodeDownload {
  id: string
  episodeDisplayTitle: string
  url: string
  libraryItemId: string
  libraryId: string
  isFinished: boolean
  failed: boolean
  appendRandomId?: boolean
  startedAt: number | null
  createdAt: number
  finishedAt: number | null
  podcastTitle: string | null
  podcastExplicit: boolean
  season: string | null
  episode: string | null
  episodeType: string
  publishedAt: number | null
  guid?: string | null
}

/** An episode of a parsed podcast RSS feed (legacy server `podcastUtils.extractEpisodeData`; `publishedAt` added by the feed parser). */
export interface PodcastFeedEpisode {
  title: string
  subtitle: string
  description: string
  descriptionPlain?: string
  pubDate?: string
  publishedAt?: number | null
  guid?: string
  episodeType: string
  season: string
  episode: string
  author: string
  duration: string
  durationSeconds: number | null
  explicit: string
  enclosure: { url: string; type?: string; length?: string }
  chaptersUrl?: string
  chaptersType?: string
  chapters?: { id: number; title: string; start: number; end?: number }[]
}

export interface ServerStatus {
  isInit: boolean
  language: string
  authMethods: string[]
  authFormData: Record<string, unknown>
  app?: string
  serverVersion?: string
  ConfigPath?: string
  MetadataPath?: string
}

export type { AudioFile }
