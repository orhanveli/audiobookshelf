import { describe, expect, test } from 'bun:test'
import { useTempDir } from '../auth/helpers'
import { asJson, loadFixtureItem } from '../helpers/fixture-items'
import type { BookExpanded } from '../../src/services/library-items'
import { bookToOldJSON, bookToOldJSONExpanded, bookToOldJSONMinified } from '../../src/serializers/book'

useTempDir()

const bookOf = async (slug: Parameters<typeof loadFixtureItem>[0]) => {
  const loaded = await loadFixtureItem(slug)
  return { ...loaded, book: loaded.item.media as BookExpanded }
}

// Key lists copied from legacy models/Book.js (toOldJSON, toOldJSONMinified, toOldJSONExpanded, oldMetadataTo*).
const METADATA_KEYS = ['title', 'subtitle', 'authors', 'narrators', 'series', 'genres', 'publishedYear', 'publishedDate', 'publisher', 'description', 'isbn', 'asin', 'language', 'explicit', 'abridged']
const METADATA_MINIFIED_KEYS = ['title', 'titleIgnorePrefix', 'subtitle', 'authorName', 'authorNameLF', 'narratorName', 'seriesName', 'genres', 'publishedYear', 'publishedDate', 'publisher', 'description', 'isbn', 'asin', 'language', 'explicit', 'abridged']
const AUDIO_FILE_KEYS = ['index', 'ino', 'metadata', 'addedAt', 'updatedAt', 'trackNumFromMeta', 'discNumFromMeta', 'trackNumFromFilename', 'discNumFromFilename', 'manuallyVerified', 'exclude', 'error', 'format', 'duration', 'bitRate', 'language', 'codec', 'timeBase', 'channels', 'channelLayout', 'chapters', 'embeddedCoverArt', 'metaTags', 'mimeType']

describe('bookToOldJSON (legacy Book.toOldJSON)', () => {
  test('key order, nested objects included', async () => {
    const { book, item } = await bookOf('book-1')
    const json = bookToOldJSON(book, item.id)
    expect(Object.keys(json)).toEqual(['id', 'libraryItemId', 'metadata', 'coverPath', 'tags', 'audioFiles', 'chapters', 'ebookFile'])
    expect(Object.keys(json.metadata)).toEqual(METADATA_KEYS)
    expect(Object.keys(json.metadata.authors[0]!)).toEqual(['id', 'name'])
    expect(Object.keys(json.metadata.series[0]!)).toEqual(['id', 'name', 'sequence'])
    expect(Object.keys((json.audioFiles as any[])[0])).toEqual(AUDIO_FILE_KEYS)
    expect(Object.keys((json.audioFiles as any[])[0].metadata)).toEqual(['filename', 'ext', 'path', 'relPath', 'size', 'mtimeMs', 'ctimeMs', 'birthtimeMs'])
  })

  test('chapters and ebook file keys', async () => {
    const solo = await bookOf('book-solo')
    expect(Object.keys(bookToOldJSON(solo.book, solo.item.id).chapters![0]!)).toEqual(Object.keys(solo.plain.media.chapters[0]))
    const ebook = await bookOf('ebook-only')
    expect(Object.keys(bookToOldJSON(ebook.book, ebook.item.id).ebookFile!)).toEqual(['ino', 'metadata', 'isSupplementary', 'addedAt', 'updatedAt', 'fileType', 'ebookFormat']) // as the scanner stored it; legacy copies the column
  })

  test('values equal legacy GET /api/items/:id for every fixture book', async () => {
    for (const slug of ['book-solo', 'book-1', 'ebook-only'] as const) {
      const { book, item, plain } = await bookOf(slug)
      expect(asJson(bookToOldJSON(book, item.id))).toEqual(plain.media)
    }
  })

  test('arrays are copies, not the row (legacy [...] and structuredClone)', async () => {
    const { book, item } = await bookOf('book-1')
    const json = bookToOldJSON(book, item.id)
    expect(json.tags).not.toBe(book.tags)
    expect(json.audioFiles).not.toBe(book.audioFiles)
    expect(json.metadata.genres).not.toBe(book.genres)
  })

  test('missing libraryItemId throws with legacy message', async () => {
    const { book } = await bookOf('book-solo')
    expect(() => bookToOldJSON(book, '')).toThrow('[Book] Cannot convert to old JSON because libraryItemId is not provided')
  })
})

describe('bookToOldJSONMinified (legacy Book.toOldJSONMinified)', () => {
  test('key order, metadata keys', async () => {
    const { book } = await bookOf('book-1')
    const json = bookToOldJSONMinified(book)
    expect(Object.keys(json)).toEqual(['id', 'metadata', 'coverPath', 'tags', 'numTracks', 'numAudioFiles', 'numChapters', 'duration', 'size', 'ebookFormat'])
    expect(Object.keys(json.metadata)).toEqual(METADATA_MINIFIED_KEYS)
  })

  test('values equal the legacy list entry for every fixture book', async () => {
    for (const slug of ['book-solo', 'book-1', 'ebook-only'] as const) {
      const { book, minified } = await bookOf(slug)
      expect(asJson(bookToOldJSONMinified(book))).toEqual(minified.media)
    }
  })

  test('derived values: numTracks skips excluded files, size adds the ebook, "Last, First" authors, series with sequence, title prefix moved to the end', async () => {
    const { book, deps } = await bookOf('book-1')
    deps.settings.serverSettings.sortingPrefixes = ['the', 'a']
    const af = (over: object) => ({ ...(book.audioFiles as any[])[0], ...over })
    const synthetic: BookExpanded = {
      ...book,
      title: 'The Hobbit',
      narrators: ['A', 'B'],
      audioFiles: [af({ exclude: true }), af({ exclude: false })],
      ebookFile: { ino: '9', metadata: { ...(book.audioFiles as any[])[0].metadata, size: 1000 }, ebookFormat: 'epub', addedAt: 1, updatedAt: 1 },
      authors: [{ ...book.authors[0]!, name: 'Jon Smith' }, { ...book.authors[0]!, name: 'Jane Q Doe' }],
      series: [
        { ...book.series[0]!, name: 'Saga', bookSeries: { ...book.series[0]!.bookSeries, sequence: '2' } },
        { ...book.series[0]!, name: 'Other', bookSeries: { ...book.series[0]!.bookSeries, sequence: null } }
      ]
    }
    const json = bookToOldJSONMinified(synthetic)
    expect(json).toMatchObject({ numTracks: 1, numAudioFiles: 2, ebookFormat: 'epub', size: (book.audioFiles as any[])[0].metadata.size * 2 + 1000 })
    expect(json.metadata).toMatchObject({ titleIgnorePrefix: 'Hobbit, The', authorName: 'Jon Smith, Jane Q Doe', authorNameLF: 'Smith, Jon, Doe, Jane Q', narratorName: 'A, B', seriesName: 'Saga #2, Other' })
  })
})

describe('title sorting prefixes come from the server settings', () => {
  test('a non-default list applies and the default one stops applying', async () => {
    const { book, deps } = await bookOf('book-1')
    deps.settings.serverSettings.sortingPrefixes = ['les']
    expect(bookToOldJSONMinified({ ...book, title: 'Les Misérables' }).metadata.titleIgnorePrefix).toBe('Misérables, Les')
    expect(bookToOldJSONMinified({ ...book, title: 'The Hobbit' }).metadata.titleIgnorePrefix).toBe('The Hobbit')
    deps.settings.serverSettings.sortingPrefixes = []
    expect(bookToOldJSONMinified({ ...book, title: 'Les Misérables' }).metadata.titleIgnorePrefix).toBe('Les Misérables')
  })
})

describe('bookToOldJSONExpanded (legacy Book.toOldJSONExpanded)', () => {
  test('key order: minified keys, then the expanded-only ones', async () => {
    const { book, item } = await bookOf('book-1')
    const json = bookToOldJSONExpanded(book, item.id)
    expect(Object.keys(json)).toEqual(['id', 'metadata', 'coverPath', 'tags', 'numTracks', 'numAudioFiles', 'numChapters', 'duration', 'size', 'ebookFormat', 'libraryItemId', 'audioFiles', 'chapters', 'ebookFile', 'tracks'])
    expect(Object.keys(json.metadata)).toEqual([...METADATA_KEYS, 'titleIgnorePrefix', 'authorName', 'authorNameLF', 'narratorName', 'seriesName', 'descriptionPlain'])
    expect(Object.keys(json.tracks[0]!)).toEqual([...AUDIO_FILE_KEYS, 'title', 'startOffset', 'contentUrl'])
  })

  test('values equal legacy GET /api/items/:id?expanded=1 for every fixture book (tracks included)', async () => {
    for (const slug of ['book-solo', 'book-1', 'ebook-only'] as const) {
      const { book, item, expanded } = await bookOf(slug)
      expect(asJson(bookToOldJSONExpanded(book, item.id))).toEqual(expanded.media)
    }
  })

  test('tracks: startOffset accumulates over included files only; descriptionPlain strips tags and decodes entities, null without a description', async () => {
    const { book, item } = await bookOf('book-1')
    const [first, second] = book.audioFiles as any[]
    const synthetic: BookExpanded = { ...book, audioFiles: [{ ...first, duration: 10 }, { ...first, ino: 'x', exclude: true, duration: 99 }, { ...second, duration: 5 }], description: '<p>Fish &amp; <b>chips</b></p>' }
    const json = bookToOldJSONExpanded(synthetic, item.id)
    expect(json.tracks.map((t) => t.startOffset)).toEqual([0, 10])
    expect(json.metadata.descriptionPlain).toBe('Fish & chips')
    expect(bookToOldJSONExpanded({ ...synthetic, description: null }, item.id).metadata.descriptionPlain).toBeNull()
  })
})
