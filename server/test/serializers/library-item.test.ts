import { beforeEach, describe, expect, test } from 'bun:test'
import { useTempDir } from '../auth/helpers'
import { asJson, FIXTURE_SLUGS, loadFixtureItem, withPrefixes } from '../helpers/fixture-items'
import { libraryItemToOldJSON, libraryItemToOldJSONExpanded, libraryItemToOldJSONMinified } from '../../src/serializers/library-item'

useTempDir()
beforeEach(() => withPrefixes(['the', 'a']))

// Key lists copied from legacy models/LibraryItem.js (toOldJSON, toOldJSONMinified, toOldJSONExpanded).
const PLAIN_KEYS = ['id', 'ino', 'oldLibraryItemId', 'libraryId', 'folderId', 'path', 'relPath', 'isFile', 'mtimeMs', 'ctimeMs', 'birthtimeMs', 'addedAt', 'updatedAt', 'lastScan', 'scanVersion', 'isMissing', 'isInvalid', 'mediaType', 'media', 'libraryFiles']
const MINIFIED_KEYS = ['id', 'ino', 'oldLibraryItemId', 'libraryId', 'folderId', 'path', 'relPath', 'isFile', 'mtimeMs', 'ctimeMs', 'birthtimeMs', 'addedAt', 'updatedAt', 'isMissing', 'isInvalid', 'mediaType', 'media', 'numFiles', 'size']

describe('libraryItemToOldJSON (legacy LibraryItem.toOldJSON)', () => {
  test('key order, libraryFiles[0] and the nested media', async () => {
    const { item } = await loadFixtureItem('book-solo')
    const json = libraryItemToOldJSON(item)
    expect(Object.keys(json)).toEqual(PLAIN_KEYS)
    expect(Object.keys(json.libraryFiles[0]!)).toEqual(['ino', 'metadata', 'isSupplementary', 'addedAt', 'updatedAt', 'fileType'])
    expect(Object.keys(json.media)).toEqual(['id', 'libraryItemId', 'metadata', 'coverPath', 'tags', 'audioFiles', 'chapters', 'ebookFile'])
  })

  test('values equal legacy GET /api/items/:id for every fixture item', async () => {
    for (const slug of FIXTURE_SLUGS) {
      const { item, plain } = await loadFixtureItem(slug)
      expect(asJson(libraryItemToOldJSON(item))).toEqual(plain)
    }
  })

  test('podcast items delegate to the podcast serializer', async () => {
    const { item } = await loadFixtureItem('podcast')
    expect(Object.keys(libraryItemToOldJSON(item).media)).toContain('episodes')
  })
})

describe('libraryItemToOldJSONMinified (legacy LibraryItem.toOldJSONMinified)', () => {
  test('key order', async () => {
    const { item } = await loadFixtureItem('book-solo')
    const json = libraryItemToOldJSONMinified(item)
    expect(Object.keys(json)).toEqual(MINIFIED_KEYS)
    expect(Object.keys(json.media)).toEqual(['id', 'metadata', 'coverPath', 'tags', 'numTracks', 'numAudioFiles', 'numChapters', 'duration', 'size', 'ebookFormat'])
  })

  test('values equal the legacy library list entry for every fixture item', async () => {
    for (const slug of FIXTURE_SLUGS) {
      const { item, minified } = await loadFixtureItem(slug)
      expect(asJson(libraryItemToOldJSONMinified(item))).toEqual(minified)
    }
  })

  test('numFiles counts libraryFiles; oldLibraryItemId comes from extraData; dates are epoch ms, missing ones undefined', async () => {
    const { item } = await loadFixtureItem('book-solo')
    const json = libraryItemToOldJSONMinified({ ...item, extraData: { oldLibraryItemId: 'li_old' }, mtime: null, libraryFiles: item.libraryFiles!.slice(0, 1) })
    expect(json).toMatchObject({ numFiles: 1, oldLibraryItemId: 'li_old', mtimeMs: undefined, addedAt: item.createdAt.valueOf() })
    expect(libraryItemToOldJSONMinified({ ...item, extraData: null }).oldLibraryItemId).toBeNull()
  })

  test('isMissing and isInvalid are coerced to booleans', async () => {
    const { item } = await loadFixtureItem('book-solo')
    expect(libraryItemToOldJSONMinified({ ...item, isMissing: null, isInvalid: null })).toMatchObject({ isMissing: false, isInvalid: false })
  })
})

describe('libraryItemToOldJSONExpanded (legacy LibraryItem.toOldJSONExpanded)', () => {
  test('key order: minified keys, then lastScan, scanVersion, libraryFiles', async () => {
    const { item } = await loadFixtureItem('book-1')
    const json = libraryItemToOldJSONExpanded(item)
    expect(Object.keys(json)).toEqual([...MINIFIED_KEYS, 'lastScan', 'scanVersion', 'libraryFiles'])
    expect(Object.keys(json.media)).toContain('tracks')
  })

  test('values equal legacy GET /api/items/:id?expanded=1 for every fixture item', async () => {
    for (const slug of FIXTURE_SLUGS) {
      const { item, expanded } = await loadFixtureItem(slug)
      expect(asJson(libraryItemToOldJSONExpanded(item))).toEqual(expanded)
    }
  })
})
