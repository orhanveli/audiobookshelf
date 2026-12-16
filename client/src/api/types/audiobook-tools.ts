import type { AudioFile, BookLibraryItem, BookMedia } from './library-item'
import type { AudioTrackJson } from './player'

/** An audio file of an expanded book, with the fields the track order page reads (legacy `AudioFile.toJSON()`). */
export interface ToolsAudioFile extends AudioFile {
  exclude?: boolean
  error?: string | null
  trackNumFromMeta?: number | null
  discNumFromMeta?: number | null
  trackNumFromFilename?: number | null
  discNumFromFilename?: number | null
}

/** `GET /api/items/:id?expanded=1` for a book: audio files with their scan fields and the playable tracks. */
export interface ExpandedBookItem extends BookLibraryItem {
  media: BookMedia & { audioFiles?: ToolsAudioFile[]; tracks?: AudioTrackJson[] }
}

/** One chapter of `GET /api/search/chapters` (Audnexus). */
export interface LookupChapter {
  lengthMs: number
  startOffsetMs: number
  startOffsetSec: number
  title: string
}

/** `GET /api/search/chapters?asin=&region=`: the chapter data, or an error with its string key. */
export interface ChapterLookupData {
  asin?: string
  brandIntroDurationMs: number
  brandOutroDurationMs: number
  chapters: LookupChapter[]
  isAccurate?: boolean
  runtimeLengthMs: number
  runtimeLengthSec: number
}

export type ChapterLookupResponse = ChapterLookupData | { error: string; stringKey: string }

/** `GET /api/items/:id/metadata-object`: the tags the embed tool writes (legacy renders each value with `{{ }}`). */
export type MetadataObject = Record<string, unknown>
