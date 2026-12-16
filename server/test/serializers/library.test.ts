import { describe, expect, test } from 'bun:test'
import { libraryToOldJSON } from '../../src/serializers/library'

// Copied from legacy/server/models/Library.js `toOldJSON` and LibraryFolder.js `toOldJSON`.
const LIBRARY_KEYS = ['id', 'name', 'folders', 'displayOrder', 'icon', 'mediaType', 'provider', 'settings', 'lastScan', 'lastScanVersion', 'createdAt', 'lastUpdate']
const FOLDER_KEYS = ['id', 'fullPath', 'libraryId', 'addedAt']

const created = new Date('2026-12-07T14:41:00.421Z')
const library = {
  id: 'lib-1',
  name: 'Books',
  displayOrder: 1,
  icon: 'database',
  mediaType: 'book',
  provider: 'google',
  lastScan: null,
  lastScanVersion: null,
  settings: { coverAspectRatio: 1, disableWatcher: false },
  extraData: { lastScanMetadataPrecedence: ['folderStructure'] },
  createdAt: created,
  updatedAt: new Date('2026-12-08T10:00:00.000Z')
}
const folder = { id: 'f-1', path: '/media/books', createdAt: created, updatedAt: created, libraryId: 'lib-1' }

describe('libraryToOldJSON', () => {
  test('same keys in the same order as legacy, folders too', () => {
    const json = libraryToOldJSON(library, [folder])
    expect(Object.keys(json)).toEqual(LIBRARY_KEYS)
    expect(Object.keys(json.folders[0]!)).toEqual(FOLDER_KEYS)
  })

  test('values: dates as epoch ms, lastScan null when unset, settings copied, extraData not exposed', () => {
    const json = libraryToOldJSON(library, [folder])
    expect(json).toEqual({
      id: 'lib-1',
      name: 'Books',
      folders: [{ id: 'f-1', fullPath: '/media/books', libraryId: 'lib-1', addedAt: created.valueOf() }],
      displayOrder: 1,
      icon: 'database',
      mediaType: 'book',
      provider: 'google',
      settings: { coverAspectRatio: 1, disableWatcher: false },
      lastScan: null,
      lastScanVersion: null,
      createdAt: created.valueOf(),
      lastUpdate: new Date('2026-12-08T10:00:00.000Z').valueOf()
    })
    expect(json.settings).not.toBe(library.settings)
    expect(libraryToOldJSON({ ...library, lastScan: created, lastScanVersion: '2.38.0' }, []).lastScan).toBe(created.valueOf())
  })

  test('a library with no folders has an empty list; null settings spread to an empty object', () => {
    const json = libraryToOldJSON({ ...library, settings: null }, [])
    expect(json.folders).toEqual([])
    expect(json.settings).toEqual({})
  })
})
