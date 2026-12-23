// Legacy utils/ffmpegHelpers.js `generateFFMetadata`, `writeFFMetadataFile`, `escapeFFMetadataValue`, `getFFMetadataObject` (:240-433).
import { writeFile } from 'node:fs/promises'
import type { ChapterObject } from '../db/json-types'
import { logger } from '../lib/logger'
import { bookAuthorName } from '../serializers/book'
import type { BookExpanded, LibraryItemExpanded } from '../services/library-items'

/** Legacy key order; falsy values dropped. */
export type FFMetadataObject = Record<string, string>

export const escapeFFMetadataValue = (value: string): string => value.replace(/([;=\n\\#])/g, '\\$1')

/** Book items only (callers check). */
export function ffMetadataObject(item: LibraryItemExpanded, audioFilesLength: number): FFMetadataObject {
  const media = item.media as BookExpanded
  const authorName = bookAuthorName(media)
  const ffmetadata: Record<string, string | null | undefined> = {
    title: media.title,
    artist: authorName,
    album_artist: authorName,
    album: (media.title || '') + (media.subtitle ? `: ${media.subtitle}` : ''),
    TIT3: media.subtitle, // mp3 only
    genre: media.genres?.join('; '),
    date: media.publishedYear,
    comment: media.description,
    description: media.description,
    composer: (media.narrators || []).join(', '),
    copyright: media.publisher,
    publisher: media.publisher, // mp3 only
    TRACKTOTAL: `${audioFilesLength}`, // mp3 only
    grouping: media.series?.map((s) => s.name + (s.bookSeries.sequence ? ` #${s.bookSeries.sequence}` : '')).join('; ')
  }
  return Object.fromEntries(Object.entries(ffmetadata).filter((entry): entry is [string, string] => !!entry[1]))
}

export function generateFFMetadata(metadata: FFMetadataObject, chapters: ChapterObject[] | null): string {
  let content = ';FFMETADATA1\n'
  for (const key in metadata) {
    if (metadata[key]) content += `${key}=${escapeFFMetadataValue(metadata[key])}\n`
  }
  for (const chapter of chapters ?? []) {
    content += '\n[CHAPTER]\n'
    content += `TIMEBASE=1/1000\n`
    content += `START=${Math.floor(chapter.start * 1000)}\n`
    content += `END=${Math.floor(chapter.end * 1000)}\n`
    if (chapter.title) content += `title=${escapeFFMetadataValue(chapter.title)}\n`
  }
  return content
}

export async function writeFFMetadataFile(metadata: FFMetadataObject, chapters: ChapterObject[] | null, path: string): Promise<boolean> {
  try {
    await writeFile(path, generateFFMetadata(metadata, chapters))
    logger.debug(`[ffmpegHelpers] Wrote ${path}`)
    return true
  } catch (error) {
    logger.error(`[ffmpegHelpers] Write ${path} failed`, error)
    return false
  }
}
