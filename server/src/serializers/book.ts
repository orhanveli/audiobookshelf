import type { AudioFileObject } from '../db/json-types'
import { nameToLastFirst } from '../lib/parse-full-name'
import { stripAllTags } from '../lib/sanitize'
import { getTitlePrefixAtEnd, sortingPrefixes } from '../lib/sorting'
import type { BookExpanded } from '../services/library-items'

// Legacy `models/Book.js`. Key order is part of the contract with clients and the parity suite.

/** Legacy `Book.includedAudioFiles`. */
export const bookIncludedAudioFiles = (book: Pick<BookExpanded, 'audioFiles'>): AudioFileObject[] => (book.audioFiles ?? []).filter((af) => !af.exclude)

/** The duration of the enabled tracks, which are what is played (upstream #5311: legacy keeps counting disabled ones). */
export const bookIncludedDuration = (book: Pick<BookExpanded, 'audioFiles'>): number => bookIncludedAudioFiles(book).reduce((total, { duration }) => total + (isNaN(duration) ? 0 : Number(duration)), 0)

/** Legacy `Book.authorName`: comma separated author names. */
export const bookAuthorName = (book: Pick<BookExpanded, 'authors'>): string => book.authors.map((au) => au.name).join(', ')

/** Legacy `Book.authorNameLF`: comma separated names in "Last, First" form. */
export const bookAuthorNameLF = (book: Pick<BookExpanded, 'authors'>): string => (book.authors.length ? book.authors.map((au) => nameToLastFirst(au.name!)).join(', ') : '')

/** Legacy `Book.seriesName`: series with their sequence ("Name #2"), comma separated. */
export const bookSeriesName = (book: Pick<BookExpanded, 'series'>): string =>
  book.series
    .map((se) => {
      const sequence = se.bookSeries?.sequence || ''
      return sequence ? `${se.name} #${sequence}` : se.name
    })
    .join(', ')

/** Legacy `Book.size`: total size of every audio file and the ebook file. */
export function bookSize(book: Pick<BookExpanded, 'audioFiles' | 'ebookFile'>): number {
  let total = 0
  for (const af of book.audioFiles ?? []) total += af.metadata.size
  if (book.ebookFile) total += book.ebookFile.metadata.size
  return total
}

/** Legacy `Book.getTracklist`: the included audio files with `title`, `startOffset` and `contentUrl` added (in that order). */
export function bookTracklist(book: Pick<BookExpanded, 'audioFiles'>, libraryItemId: string) {
  let startOffset = 0
  return bookIncludedAudioFiles(book).map((af) => {
    const track = { ...structuredClone(af), title: af.metadata.filename, startOffset, contentUrl: `/api/items/${libraryItemId}/file/${af.ino}` }
    startOffset += af.duration
    return track
  })
}

/** Legacy `Book.hasAudioTracks`. */
export const bookHasAudioTracks = (book: Pick<BookExpanded, 'audioFiles'>): boolean => !!bookIncludedAudioFiles(book).length

/** Legacy `Book.hasMediaFiles`. */
export const bookHasMediaFiles = (book: Pick<BookExpanded, 'audioFiles' | 'ebookFile'>): boolean => bookHasAudioTracks(book) || !!book.ebookFile

/** Legacy `Book.oldMetadataToJSON`: the old model kept metadata in a separate object. */
export function bookOldMetadataToJSON(book: BookExpanded) {
  return {
    title: book.title,
    subtitle: book.subtitle,
    authors: book.authors.map((au) => ({ id: au.id, name: au.name })),
    narrators: [...(book.narrators || [])],
    series: book.series.map((se) => ({ id: se.id, name: se.name, sequence: se.bookSeries.sequence })),
    genres: [...(book.genres || [])],
    publishedYear: book.publishedYear,
    publishedDate: book.publishedDate,
    publisher: book.publisher,
    description: book.description,
    isbn: book.isbn,
    asin: book.asin,
    language: book.language,
    explicit: book.explicit,
    abridged: book.abridged
  }
}

/** Legacy `Book.oldMetadataToJSONMinified`. */
function oldMetadataToJSONMinified(book: BookExpanded) {
  return {
    title: book.title,
    titleIgnorePrefix: getTitlePrefixAtEnd(book.title, sortingPrefixes()),
    subtitle: book.subtitle,
    authorName: bookAuthorName(book),
    authorNameLF: bookAuthorNameLF(book),
    narratorName: (book.narrators || []).join(', '),
    seriesName: bookSeriesName(book),
    genres: [...(book.genres || [])],
    publishedYear: book.publishedYear,
    publishedDate: book.publishedDate,
    publisher: book.publisher,
    description: book.description,
    isbn: book.isbn,
    asin: book.asin,
    language: book.language,
    explicit: book.explicit,
    abridged: book.abridged
  }
}

/** Legacy `Book.oldMetadataToJSONExpanded`: `oldMetadataToJSON` plus the derived names, in this order. */
function oldMetadataToJSONExpanded(book: BookExpanded) {
  return {
    ...bookOldMetadataToJSON(book),
    titleIgnorePrefix: getTitlePrefixAtEnd(book.title, sortingPrefixes()),
    authorName: bookAuthorName(book),
    authorNameLF: bookAuthorNameLF(book),
    narratorName: (book.narrators || []).join(', '),
    seriesName: bookSeriesName(book),
    descriptionPlain: book.description ? stripAllTags(book.description) : null
  }
}

function requireLibraryItemId(libraryItemId: string) {
  if (!libraryItemId) throw new Error('[Book] Cannot convert to old JSON because libraryItemId is not provided')
}

/** Legacy `Book.toOldJSON(libraryItemId)`. */
export function bookToOldJSON(book: BookExpanded, libraryItemId: string) {
  requireLibraryItemId(libraryItemId)
  return {
    id: book.id,
    libraryItemId,
    metadata: bookOldMetadataToJSON(book),
    coverPath: book.coverPath,
    tags: [...(book.tags || [])],
    audioFiles: structuredClone(book.audioFiles),
    chapters: structuredClone(book.chapters),
    ebookFile: structuredClone(book.ebookFile)
  }
}

/** Legacy `Book.toOldJSONMinified()`: list and shelf endpoints. */
export function bookToOldJSONMinified(book: BookExpanded) {
  return {
    id: book.id,
    metadata: oldMetadataToJSONMinified(book),
    coverPath: book.coverPath,
    tags: [...(book.tags || [])],
    numTracks: bookIncludedAudioFiles(book).length,
    numAudioFiles: book.audioFiles?.length || 0,
    numChapters: book.chapters?.length || 0,
    duration: book.duration,
    size: bookSize(book),
    ebookFormat: book.ebookFile?.ebookFormat
  }
}

/** Legacy `Book.toOldJSONExpanded(libraryItemId)`: a strict superset of the minified JSON, built the same way (spread, then the expanded-only keys). */
export function bookToOldJSONExpanded(book: BookExpanded, libraryItemId: string) {
  requireLibraryItemId(libraryItemId)
  return {
    ...bookToOldJSONMinified(book),
    libraryItemId,
    metadata: oldMetadataToJSONExpanded(book),
    audioFiles: structuredClone(book.audioFiles),
    chapters: structuredClone(book.chapters),
    ebookFile: structuredClone(book.ebookFile),
    tracks: bookTracklist(book, libraryItemId)
  }
}
