import { describe, expect, test } from 'bun:test'
import { useTempDir } from '../auth/helpers'
import { asJson, fixtureJson, loadFixtureItem } from '../helpers/fixture-items'
import { audioFileToJSON, audioTrackFromAudioFile, audioTrackFromStream, chaptersToJSON, ebookFileToJSON, getLibraryFileType, libraryFileToJSON } from '../../src/serializers/files'

useTempDir()

const FILE_METADATA_KEYS = ['filename', 'ext', 'path', 'relPath', 'size', 'mtimeMs', 'ctimeMs', 'birthtimeMs']

describe('LibraryFile.toJSON (legacy objects/files/LibraryFile.js)', () => {
  test('key order, nested metadata included', async () => {
    const { item } = await loadFixtureItem('book-solo')
    const json = libraryFileToJSON(item.libraryFiles![0]!)
    expect(Object.keys(json)).toEqual(['ino', 'metadata', 'isSupplementary', 'addedAt', 'updatedAt', 'fileType'])
    expect(Object.keys(json.metadata)).toEqual(FILE_METADATA_KEYS)
  })

  test('values equal legacy for every file of every fixture item', async () => {
    for (const slug of ['book-solo', 'book-1', 'ebook-only', 'podcast'] as const) {
      const { item, expanded } = await loadFixtureItem(slug)
      expect(asJson(item.libraryFiles!.map(libraryFileToJSON))).toEqual(expanded.libraryFiles)
    }
  })

  test('isSupplementary undefined becomes null; unknown extensions are "unknown"; a missing extension has no format', () => {
    const base = { ino: '1', metadata: { filename: 'a', ext: '.mp3', path: '/a', relPath: 'a', size: 1, mtimeMs: 1, ctimeMs: 1, birthtimeMs: 1 }, addedAt: 1, updatedAt: 1 }
    expect(libraryFileToJSON(base).isSupplementary).toBeNull()
    expect(libraryFileToJSON({ ...base, isSupplementary: false }).isSupplementary).toBe(false)
    expect(libraryFileToJSON(base).fileType).toBe('audio')
    expect(libraryFileToJSON({ ...base, metadata: { ...base.metadata, ext: '.xyz' } }).fileType).toBe('unknown')
    expect(libraryFileToJSON({ ...base, metadata: { ...base.metadata, ext: '' } }).fileType).toBe('unknown')
  })

  test('getLibraryFileType: one type per legacy globals list, case-insensitive', () => {
    expect([getLibraryFileType('.JPG'), getLibraryFileType('.m4b'), getLibraryFileType('.epub'), getLibraryFileType('.nfo'), getLibraryFileType('.opf'), getLibraryFileType('.json'), getLibraryFileType('.bin')]).toEqual(['image', 'audio', 'ebook', 'text', 'metadata', 'metadata', 'unknown'])
  })
})

describe('FileMetadata.toJSON with no metadata', () => {
  test('LibraryFile and EBookFile keep the eight keys as null (legacy `new FileMetadata(null)`), AudioFile leaves them undefined (`data.metadata || {}`)', () => {
    const nulls = Object.fromEntries(FILE_METADATA_KEYS.map((k) => [k, null]))
    expect(asJson(libraryFileToJSON({ ino: '1', metadata: null, addedAt: 1, updatedAt: 1 } as any).metadata)).toEqual(nulls)
    expect(asJson(ebookFileToJSON({ ino: '1', metadata: null, ebookFormat: 'epub', addedAt: 1, updatedAt: 1 } as any).metadata)).toEqual(nulls)
    expect(asJson(audioFileToJSON({ index: 1, ino: '1', metadata: null } as any).metadata)).toEqual({})
  })
})

describe('AudioFile.toJSON (legacy objects/files/AudioFile.js)', () => {
  test('key order and values: re-serialising a stored audio file gives the stored JSON back', async () => {
    const { item } = await loadFixtureItem('book-solo')
    const stored = (item.media as any).audioFiles[0]
    const json = audioFileToJSON(stored)
    expect(Object.keys(json)).toEqual(['index', 'ino', 'metadata', 'addedAt', 'updatedAt', 'trackNumFromMeta', 'discNumFromMeta', 'trackNumFromFilename', 'discNumFromFilename', 'manuallyVerified', 'exclude', 'error', 'format', 'duration', 'bitRate', 'language', 'codec', 'timeBase', 'channels', 'channelLayout', 'chapters', 'embeddedCoverArt', 'metaTags', 'mimeType'])
    expect(Object.keys(json.metadata)).toEqual(FILE_METADATA_KEYS)
    expect(asJson(json)).toEqual(fixtureJson('item-book-solo.json').media.audioFiles[0])
  })

  test('mimeType follows the format (unknown formats are audio/mpeg), metaTags keep only set tags', () => {
    const af = { index: 1, ino: '1', metadata: { filename: 'a.flac', ext: '.flac', path: '/a.flac', relPath: 'a.flac', size: 1, mtimeMs: 1, ctimeMs: 1, birthtimeMs: 1 }, addedAt: 1, updatedAt: 1, metaTags: { tagTitle: 'T', tagAlbum: '' } } as any
    expect(audioFileToJSON(af).mimeType).toBe('audio/flac')
    expect(audioFileToJSON({ ...af, metadata: { ...af.metadata, ext: '.xyz' } }).mimeType).toBe('audio/mpeg')
    expect(audioFileToJSON(af).metaTags).toEqual({ tagTitle: 'T' })
    expect(audioFileToJSON({ ...af, metaTags: undefined }).metaTags).toEqual({})
    expect(audioFileToJSON({ ...af, cdNumFromFilename: 2 }).discNumFromFilename).toBe(2)
  })
})

describe('AudioTrack (legacy objects/files/AudioTrack.js)', () => {
  test('from an audio file: key order, contentUrl, title and a copy of the metadata', async () => {
    const { item } = await loadFixtureItem('book-solo')
    const af = (item.media as any).audioFiles[0]
    const track = audioTrackFromAudioFile(item.id, af, 12.5)
    expect(Object.keys(track)).toEqual(['index', 'startOffset', 'duration', 'title', 'contentUrl', 'mimeType', 'codec', 'metadata'])
    expect(Object.keys(track.metadata!)).toEqual(FILE_METADATA_KEYS)
    expect(track).toMatchObject({ index: af.index, startOffset: 12.5, duration: af.duration, title: af.metadata.filename, contentUrl: `/api/items/${item.id}/file/${af.ino}`, mimeType: af.mimeType })
  })

  test('from a stream: index 1, offset 0, HLS mime type, no metadata', () => {
    expect(audioTrackFromStream('Title', 60, '/hls/s/output.m3u8')).toEqual({ index: 1, startOffset: 0, duration: 60, title: 'Title', contentUrl: '/hls/s/output.m3u8', mimeType: 'application/vnd.apple.mpegurl', codec: null, metadata: null })
  })
})

describe('EBookFile.toJSON and chapters', () => {
  test('ebook file: key order; values are the stored ones (the column also keeps the LibraryFile keys, which EBookFile.toJSON drops)', async () => {
    const { item, expanded } = await loadFixtureItem('ebook-only')
    const json = ebookFileToJSON((item.media as any).ebookFile)
    expect(Object.keys(json)).toEqual(['ino', 'metadata', 'ebookFormat', 'addedAt', 'updatedAt'])
    const { isSupplementary: _s, fileType: _f, ...stored } = expanded.media.ebookFile
    expect(asJson(json)).toEqual(stored)
  })

  test('ebookFormat falls back to the extension', () => {
    const file = { ino: '1', metadata: { filename: 'a.epub', ext: '.EPUB', path: '/a', relPath: 'a', size: 1, mtimeMs: 1, ctimeMs: 1, birthtimeMs: 1 }, addedAt: 1, updatedAt: 1 } as any
    expect(ebookFileToJSON(file).ebookFormat).toBe('epub')
  })

  test('chapters: a deep copy with the stored key order, [] for null', async () => {
    const { item, expanded } = await loadFixtureItem('book-solo')
    const chapters = chaptersToJSON((item.media as any).chapters)
    expect(Object.keys(chapters[0]!)).toEqual(Object.keys(expanded.media.chapters[0]))
    expect(asJson(chapters)).toEqual(expanded.media.chapters)
    expect(chapters[0]).not.toBe((item.media as any).chapters[0])
    expect(chaptersToJSON(null)).toEqual([])
  })
})
