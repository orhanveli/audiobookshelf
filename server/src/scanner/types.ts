import type { AudioFileObject, ChapterObject } from '../db/json-types'

/** Legacy `ScanResult` (`utils/constants.js`): what `scanLibraryItem` answers. */
export const ScanResult = { NOTHING: 0, ADDED: 1, UPDATED: 2, REMOVED: 3, UPTODATE: 4 } as const

/** Legacy `BookMetadataObject` (`BookScanner.getBookMetadataFromScanData`), keys in that order. `undefined`: no source had a value. */
export interface BookScanMetadata {
  title: string
  titleIgnorePrefix: string | undefined
  subtitle: string | null | undefined
  publishedYear: string | null | undefined
  publisher: string | null | undefined
  description: string | null | undefined
  isbn: string | null | undefined
  asin: string | null | undefined
  language: string | null | undefined
  narrators: string[]
  genres: string[]
  tags: string[]
  authors: string[]
  series: Array<{ name: string; sequence: string | null }>
  chapters: ChapterObject[]
  explicit: boolean | undefined
  abridged: boolean | undefined
  coverPath: string | null | undefined
}

/** Legacy `PodcastMetadataObject` (`PodcastScanner.getPodcastMetadataFromScanData`), keys in that order. */
export interface PodcastScanMetadata {
  title: string
  titleIgnorePrefix: string | undefined
  author: string | null | undefined
  releaseDate: string | null | undefined
  feedURL: string | null | undefined
  imageURL: string | null | undefined
  description: string | null | undefined
  itunesPageURL: string | null | undefined
  itunesId: string | null | undefined
  itunesArtistId: string | null | undefined
  language: string | null | undefined
  podcastType: string | null | undefined
  explicit: boolean | undefined
  tags: string[]
  genres: string[]
}

/** The episode legacy builds from an audio file (`PodcastScanner` `newEpisode`), keys in that order. */
export interface EpisodeScanFields {
  title: string | null
  subtitle: string | null
  season: string | null
  episode: string | null
  episodeType: string | null
  pubDate: string | null
  /** Epoch ms; the column takes a `Date`. */
  publishedAt: number | null
  description: string | null
  audioFile: AudioFileObject
  chapters: ChapterObject[]
}
