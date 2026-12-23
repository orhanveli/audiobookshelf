// Legacy utils/generators/abmetadataGenerator.js `parseJson` (metadata.json read by the scanner).
import type { ChapterObject } from '../../db/json-types'
import { logger } from '../../lib/logger'
import { MAX_LOGGED_TEXT } from '../log-text'
import { dedupeNames } from './name-string'
import { parseSeriesString } from './series-string'

type ExpectedType = 'string' | 'boolean' | 'stringArray'

const mediaTypeKeys: Record<string, Record<string, ExpectedType>> = {
  book: {
    tags: 'stringArray',
    title: 'string',
    subtitle: 'string',
    authors: 'stringArray',
    narrators: 'stringArray',
    series: 'stringArray',
    genres: 'stringArray',
    publishedYear: 'string',
    publishedDate: 'string',
    publisher: 'string',
    description: 'string',
    isbn: 'string',
    asin: 'string',
    language: 'string',
    explicit: 'boolean',
    abridged: 'boolean'
  },
  podcast: {
    tags: 'stringArray',
    title: 'string',
    author: 'string',
    description: 'string',
    releaseDate: 'string',
    genres: 'stringArray',
    feedURL: 'string',
    imageURL: 'string',
    itunesPageURL: 'string',
    itunesId: 'string',
    itunesArtistId: 'string',
    asin: 'string',
    language: 'string',
    explicit: 'boolean',
    podcastType: 'string'
  }
}

/**
 * Legacy `parseJsonMetadataText`: the keys of `mediaType` that hold a valid value, in the table's order; `series` parsed into
 * `{ name, sequence }`, book `chapters` cleaned. Null (logged) when the text is not JSON or the media type is unknown.
 */
export function parseAbMetadataJson(text: string, mediaType: string): Record<string, unknown> | null {
  try {
    const abmetadataData = JSON.parse(text)

    // Old metadata.json used nested "metadata"
    if (abmetadataData.metadata) {
      for (const key in abmetadataData.metadata) {
        if (abmetadataData.metadata[key] === undefined) continue
        let newModelKey = key
        if (key === 'feedUrl') newModelKey = 'feedURL'
        else if (key === 'imageUrl') newModelKey = 'imageURL'
        else if (key === 'itunesPageUrl') newModelKey = 'itunesPageURL'
        else if (key === 'type') newModelKey = 'podcastType'
        abmetadataData[newModelKey] = abmetadataData.metadata[key]
      }
    }
    delete abmetadataData.metadata

    const expectedKeys = mediaTypeKeys[mediaType]
    if (!expectedKeys) {
      logger.error(`[abmetadataGenerator] Invalid media type "${mediaType}"`)
      return null
    }

    const validated: Record<string, any> = {}
    for (const key in expectedKeys) {
      if (!(key in abmetadataData)) continue
      const validatedValue = validateMetadataValue(key, abmetadataData[key], expectedKeys[key]!)
      if (validatedValue !== undefined) validated[key] = validatedValue
    }

    if (validated.series?.length) {
      validated.series = validated.series.map((series: string) => parseSeriesString(series)).filter(Boolean)
    }

    if (mediaType === 'book' && 'chapters' in abmetadataData) {
      if (abmetadataData.chapters === null) {
        validated.chapters = []
      } else if (Array.isArray(abmetadataData.chapters)) {
        const cleanedChapters = cleanChaptersArray(abmetadataData.chapters, validated.title ?? abmetadataData.title)
        if (cleanedChapters) validated.chapters = cleanedChapters
      } else {
        logger.warn(`[abmetadataGenerator] Invalid metadata key "chapters" expected array, got ${typeof abmetadataData.chapters}`)
      }
    }

    return validated
  } catch (error) {
    logger.error(`[abmetadataGenerator] Invalid metadata.json JSON`, error)
    return null
  }
}

/** The value to keep, or undefined to drop the key (logged). */
function validateMetadataValue(key: string, value: unknown, expectedType: ExpectedType): unknown {
  if (expectedType === 'string') {
    if (value === null) return null
    if (typeof value === 'number') return String(value)
    if (typeof value === 'string') return value
    logger.warn(`[abmetadataGenerator] Invalid metadata key "${key}" expected string, got ${typeof value}`)
    return undefined
  }

  if (expectedType === 'boolean') {
    if (value === null) return null
    if (typeof value === 'boolean') return value
    if (typeof value === 'string') {
      const lower = value.toLowerCase()
      if (lower === 'true') return true
      if (lower === 'false') return false
    }
    logger.warn(`[abmetadataGenerator] Invalid metadata key "${key}" expected boolean, got ${typeof value}`)
    return undefined
  }

  // stringArray: filter empty strings and deduplicate
  if (value === null) return []
  if (!Array.isArray(value)) {
    logger.warn(`[abmetadataGenerator] Invalid metadata key "${key}" expected string array, got ${typeof value}`)
    return undefined
  }
  return dedupeNames(value)
}

/** Chapters renumbered from 0; null (logged) at the first chapter with a bad start, end or title. */
function cleanChaptersArray(chaptersArray: Record<string, any>[], mediaTitle: string): ChapterObject[] | null {
  const chapters: ChapterObject[] = []
  let index = 0
  for (const chap of chaptersArray) {
    if (chap.start === null || isNaN(chap.start)) {
      logger.error(`[abmetadataGenerator] Invalid chapter start time ${chap.start} for "${mediaTitle}" metadata file`.slice(0, MAX_LOGGED_TEXT))
      return null
    }
    if (chap.end === null || isNaN(chap.end)) {
      logger.error(`[abmetadataGenerator] Invalid chapter end time ${chap.end} for "${mediaTitle}" metadata file`.slice(0, MAX_LOGGED_TEXT))
      return null
    }
    if (!chap.title || typeof chap.title !== 'string') {
      logger.error(`[abmetadataGenerator] Invalid chapter title ${chap.title} for "${mediaTitle}" metadata file`.slice(0, MAX_LOGGED_TEXT))
      return null
    }
    chapters.push({ id: index++, start: chap.start, end: chap.end, title: chap.title })
  }
  return chapters
}
