import type { MediaType } from './library'

export interface AuthorRef {
  id: string
  name: string
}

export interface SeriesRef {
  id: string
  name: string
  sequence?: string | null
}

export interface BookMetadata {
  title: string | null
  titleIgnorePrefix?: string
  subtitle: string | null
  authors: AuthorRef[]
  narrators: string[]
  series: SeriesRef[]
  genres: string[]
  publishedYear: string | null
  publishedDate: string | null
  publisher: string | null
  description: string | null
  isbn: string | null
  asin: string | null
  language: string | null
  explicit: boolean
  abridged: boolean
  authorName?: string
  authorNameLF?: string
  narratorName?: string
  seriesName?: string
  descriptionPlain?: string
}

export interface PodcastMetadata {
  title: string | null
  titleIgnorePrefix?: string
  author: string | null
  description: string | null
  descriptionPlain?: string
  releaseDate: string | null
  genres: string[]
  feedUrl: string | null
  imageUrl: string | null
  itunesPageUrl: string | null
  itunesId: string | null
  itunesArtistId: string | null
  explicit: boolean
  language: string | null
  type: string | null
}

export interface Chapter {
  id: number
  start: number
  end: number
  title: string
}

export interface AudioFile {
  index: number
  ino: string
  metadata: { filename: string; ext: string; path: string; relPath: string; size: number; mtimeMs: number; ctimeMs: number; birthtimeMs: number }
  addedAt: number
  updatedAt: number
  duration: number
  bitRate: number
  format: string
  codec: string
  channels: number
  channelLayout: string
  mimeType: string
  chapters?: Chapter[]
  [extra: string]: unknown
}

export interface PodcastEpisode {
  libraryItemId: string
  podcastId: string
  id: string
  index: number | null
  season: string | null
  episode: string | null
  episodeType: string | null
  title: string
  subtitle: string | null
  description: string | null
  enclosure: { url: string; type?: string; length?: string } | null
  guid: string | null
  pubDate: string | null
  chapters: Chapter[]
  audioFile: AudioFile | null
  publishedAt: number | null
  addedAt: number
  updatedAt: number
  duration?: number
  size?: number
}

interface MediaBase {
  id: string
  libraryItemId: string
  coverPath: string | null
  tags: string[]
  size?: number
}

export interface BookMedia extends MediaBase {
  metadata: BookMetadata
  audioFiles?: AudioFile[]
  chapters?: Chapter[]
  ebookFile?: { ino: string; metadata: AudioFile['metadata']; ebookFormat: string } | null
  ebookFormat?: string | null
  duration?: number
  numTracks?: number
  numAudioFiles?: number
  numChapters?: number
}

export interface PodcastMedia extends MediaBase {
  metadata: PodcastMetadata
  episodes?: PodcastEpisode[]
  autoDownloadEpisodes: boolean
  autoDownloadSchedule: string | null
  lastEpisodeCheck: number
  maxEpisodesToKeep: number
  maxNewEpisodesToDownload: number
  numEpisodes?: number
}

interface LibraryItemBase {
  id: string
  ino: string
  libraryId: string
  folderId: string
  path: string
  relPath: string
  isFile: boolean
  mtimeMs: number
  ctimeMs: number
  birthtimeMs: number
  addedAt: number
  updatedAt: number
  lastScan?: number | null
  scanVersion?: string | null
  isMissing: boolean
  isInvalid: boolean
  numFiles?: number
  size?: number
  /** Present on media-progress covers on `/users/:id` (legacy `getLibraryItemCoverSrc` workaround). */
  libraryItemId?: string
  [extra: string]: unknown
}

export interface BookLibraryItem extends LibraryItemBase {
  mediaType: Extract<MediaType, 'book'>
  media: BookMedia
}

export interface PodcastLibraryItem extends LibraryItemBase {
  mediaType: Extract<MediaType, 'podcast'>
  media: PodcastMedia
}

/** Legacy `LibraryItem.toOldJSON*()`; minified, full and expanded shapes share these fields. */
export type LibraryItem = BookLibraryItem | PodcastLibraryItem
