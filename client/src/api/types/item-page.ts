import type { AudioFile, BookMedia, LibraryItem } from './library-item'
import type { MediaItemShare, PodcastEpisodeDownload, PodcastFeedEpisode, RssFeed } from './misc'

/** Legacy `AudioTrack` in an expanded book (`media.tracks`). */
export interface AudioTrack {
  index: number
  startOffset: number
  duration: number
  title: string
  contentUrl: string
  mimeType: string
  codec?: string
  metadata: AudioFile['metadata']
}

/** Legacy `LibraryFile` (`libraryItem.libraryFiles`). */
export interface LibraryFile {
  ino: string
  metadata: AudioFile['metadata']
  isSupplementary?: boolean | null
  addedAt: number
  updatedAt: number
  fileType: string
}

/** `GET /api/items/:id?expanded=1&include=downloads,rssfeed,share` (legacy `LibraryItemController.findOne`). */
export type ItemPageLibraryItem = LibraryItem & {
  libraryFiles?: LibraryFile[]
  rssFeed?: RssFeed | null
  mediaItemShare?: MediaItemShare | null
  episodeDownloadsQueued?: PodcastEpisodeDownload[]
  episodesDownloading?: PodcastEpisodeDownload[]
}

/** An expanded book's media (`toOldJSONExpanded`) carries its tracks. */
export type ExpandedBookMedia = BookMedia & { tracks?: AudioTrack[] }

/** `POST /api/podcasts/feed` */
export interface PodcastFeedResponse {
  podcast: { episodes?: PodcastFeedEpisode[] }
}

/** `POST /api/feeds/:entityType/:entityId/open` */
export interface OpenFeedResponse {
  feed: RssFeed
}

/** `POST /api/podcasts/:id/match-episodes` */
export interface MatchEpisodesResponse {
  numEpisodesUpdated: number
}
