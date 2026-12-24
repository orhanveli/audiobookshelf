import { describe, expect, setDefaultTimeout, spyOn, test } from 'bun:test'
import { chmodSync, copyFileSync, mkdirSync, readdirSync, renameSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import * as fsPromises from 'node:fs/promises'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { libraryFolders, libraryItems } from '../../src/db/schema'
import { LibraryItemScanner } from '../../src/scanner/library-item-scanner'
import { ScanService } from '../../src/scanner/scan-service'
import { ScanResult } from '../../src/scanner/types'
import type { BookExpanded, LibraryItemExpanded, PodcastExpanded } from '../../src/services/library-items'
import { logPrefix, logs, useTempDir } from '../auth/helpers'
import { setup, useScanRoot } from './scan-setup'
import { wrongRecipients } from '../helpers/recording-ports'

setDefaultTimeout(30_000) // starts the real ffmpeg and ffprobe
useTempDir()
useScanRoot()

type MediaType = 'book' | 'podcast'
const isRoot = process.getuid?.() === 0

/** One item, `Item`, with a file in a folder of its own, and another item beside it: the library folder is not empty without `Item`. */
async function itemSetup(mediaType: MediaType = 'book') {
  const s = await setup({}, {}, mediaType)
  const scanner = new LibraryItemScanner(s.sc)
  s.putMedia('Item/01.mp3')
  s.putMedia('Item/CD 2/02.mp3')
  s.putMedia('Other/01.mp3')
  await s.add('Item')
  await s.add('Other')
  const { id } = await s.rowAt('Item')
  s.calls.length = 0
  const emitted = () => s.calls.filter((c) => c.port === 'realtime').map((c) => c.args[0] as string)
  const item = async () => (await s.deps.libraryItems.getExpandedById(id))!
  const tracks = async () => {
    const { media } = await item()
    return mediaType === 'book' ? (media as BookExpanded).audioFiles! : (media as PodcastExpanded).podcastEpisodes.map((episode) => episode.audioFile!)
  }
  const library = async () => (await s.deps.libraries.findByIdWithFolders(s.libraryId))!
  return { ...s, scanner, id, emitted, item, tracks, library }
}
/** Replaced as an embed does it: another file, renamed over the old one. */
function replaceFile(path: string, extra = 'x') {
  copyFileSync(path, `${path}.new`)
  writeFileSync(`${path}.new`, extra, { flag: 'a' })
  renameSync(`${path}.new`, path)
}

describe('scanLibraryItem', () => {
  test('an unknown item, and one whose library folder is not in the database: NOTHING, logged', async () => {
    const s = await itemSetup()
    expect(await s.scanner.scanLibraryItem('nope')).toBe(ScanResult.NOTHING)
    expect(logs.error).toHaveBeenLastCalledWith(logPrefix('ERROR'), '[LibraryItemScanner] Library item not found "nope"')
    s.deps.sqlite.run('PRAGMA foreign_keys = OFF')
    await s.deps.db.delete(libraryFolders).where(eq(libraryFolders.id, s.folderId))
    expect(await s.scanner.scanLibraryItem(s.id)).toBe(ScanResult.NOTHING)
    expect(logs.error).toHaveBeenLastCalledWith(logPrefix('ERROR'), `[LibraryItemScanner] Library "${s.libraryId}" not found for library item "${s.id}"`)
  })

  test.each(['book', 'podcast'] as const)('%s: nothing changed is UPTODATE, without a write or an event', async (mediaType) => {
    const s = await itemSetup(mediaType)
    const before = s.dump()
    expect(await s.scanner.scanLibraryItem(s.id)).toBe(ScanResult.UPTODATE)
    expect(s.dump()).toEqual(before)
    expect(s.emitted()).toEqual([])
  })

  test.each(['book', 'podcast'] as const)('%s: a touched file is UPDATED, saved, and sent as item_updated', async (mediaType) => {
    const s = await itemSetup(mediaType)
    const file = join(s.dir, 'Item/01.mp3')
    utimesSync(file, 1000, 1000)
    expect(await s.scanner.scanLibraryItem(s.id)).toBe(ScanResult.UPDATED)
    const { method, args } = s.calls.find((c) => c.port === 'realtime')!
    expect([method, args[0]]).toEqual(['libraryItemEmitter', 'item_updated'])
    expect(args[1]).toEqual(await s.item())
    expect((await s.item()).libraryFiles!.find((lf) => lf.metadata.path === file)!.metadata.mtimeMs).toBe(1_000_000)
    expect(await s.scanner.scanLibraryItem(s.id)).toBe(ScanResult.UPTODATE)
  })

  test('only the folder changed: UPDATED, as legacy', async () => {
    const s = await itemSetup('podcast')
    utimesSync(join(s.dir, 'Item'), 1000, 1000)
    expect(await s.scanner.scanLibraryItem(s.id)).toBe(ScanResult.UPDATED)
    expect(s.emitted()).toEqual(['item_updated'])
    expect((await s.item()).mtime!.valueOf()).toBe(1_000_000)
  })

  test('authors and series left without books go after item_updated', async () => {
    const s = await setup()
    const scanner = new LibraryItemScanner(s.sc)
    s.putMedia('Item/01.mp3')
    s.put('Item/metadata.json', JSON.stringify({ title: 'T', authors: ['Old Author'], series: ['Old Series #1'] }))
    await s.add('Item')
    const row = await s.rowAt('Item')
    s.put('Item/metadata.json', JSON.stringify({ title: 'T', authors: ['New Author'], series: ['New Series #1'] }))
    s.calls.length = 0
    expect(await scanner.scanLibraryItem(row.id)).toBe(ScanResult.UPDATED)
    expect(s.calls.filter((c) => c.port === 'realtime').map((c) => c.args[0])).toEqual(['author_added', 'item_updated', 'author_removed', 'series_removed'])
    expect(wrongRecipients(s.calls)).toEqual([])
  })

  test.each(['book', 'podcast'] as const)('%s: a file replaced by rename (embed) keeps its one item, with the new inode', async (mediaType) => {
    const s = await itemSetup(mediaType)
    const file = join(s.dir, 'Item/01.mp3')
    const before = await s.tracks()
    replaceFile(file)
    const ino = String(statSync(file, { bigint: true }).ino)
    expect(before.map((track) => track.ino)).not.toContain(ino)

    expect(await s.scanner.scanLibraryItem(s.id)).toBe(ScanResult.UPDATED)
    const item = await s.item()
    expect(item.isMissing).toBe(false)
    expect(item.libraryFiles!.find((lf) => lf.metadata.path === file)!.ino).toBe(ino)
    expect((await s.tracks()).map((track) => track.metadata.path)).toEqual(before.map((track) => track.metadata.path))
    expect((await s.tracks()).find((track) => track.metadata.path === file)!.ino).toBe(ino)
    const rows = await s.deps.db.select().from(libraryItems).where(eq(libraryItems.libraryId, s.libraryId))
    expect(rows.map((row) => row.relPath).sort()).toEqual(['Item', 'Other'])
  })

  test('a scan that fails rejects and leaves the item as it was: the next one finds the change', async () => {
    const s = await itemSetup()
    replaceFile(join(s.dir, 'Item/01.mp3'))
    const before = s.dump()
    spyOn(s.sc.audioFiles, 'executeMediaFileScans').mockRejectedValueOnce(new Error('probe broke'))
    await expect(s.scanner.scanLibraryItem(s.id)).rejects.toThrow('probe broke')
    expect(s.dump()).toEqual(before)
    expect(s.emitted()).toEqual([])
    expect(await s.scanner.scanLibraryItem(s.id)).toBe(ScanResult.UPDATED)
  })
})

describe('an item folder that vanished or cannot be read (not as legacy)', () => {
  test.each(['book', 'podcast'] as const)('%s: a deleted folder makes the item missing and nothing else; it is found again', async (mediaType) => {
    const s = await itemSetup(mediaType)
    const [before, tracks] = [await s.item(), await s.tracks()]
    renameSync(join(s.dir, 'Item'), join(s.dir, '.away'))

    expect(await s.scanner.scanLibraryItem(s.id)).toBe(ScanResult.UPDATED)
    const { updatedAt, isMissing, ...rest } = await s.item()
    expect(isMissing).toBe(true)
    expect(updatedAt.valueOf()).toBeGreaterThan(before.updatedAt.valueOf())
    expect({ ...rest, updatedAt: before.updatedAt, isMissing: false } as LibraryItemExpanded).toEqual(before)
    expect(s.calls.filter((c) => c.port === 'realtime').map((c) => [c.args[0], (c.args[1] as LibraryItemExpanded).isMissing])).toEqual([['item_updated', true]])

    s.calls.length = 0
    expect(await s.scanner.scanLibraryItem(s.id)).toBe(ScanResult.UPTODATE)
    expect(s.emitted()).toEqual([])

    renameSync(join(s.dir, '.away'), join(s.dir, 'Item'))
    expect(await s.scanner.scanLibraryItem(s.id)).toBe(ScanResult.UPDATED)
    expect((await s.item()).isMissing).toBe(false)
    expect(await s.tracks()).toEqual(tracks)
  })

  /** Each makes the item unreadable and answers how to undo it. */
  const swap = (dir: string, empty: boolean) => {
    renameSync(dir, `${dir}-away`)
    if (empty) mkdirSync(dir)
  }
  const close = (path: string) => chmodSync(path, 0)
  const cases: Array<[string, (dir: string) => void, boolean]> = [
    ['the library folder is gone', (dir) => swap(dir, false), false],
    ['the library folder is empty, as an unmounted share leaves it', (dir) => swap(dir, true), false],
    ['the item folder is empty', (dir) => (renameSync(join(dir, 'Item'), join(dir, '.away')), mkdirSync(join(dir, 'Item'))), false],
    ['the item folder is a file now', (dir) => (renameSync(join(dir, 'Item'), join(dir, '.away')), writeFileSync(join(dir, 'Item'), '')), false],
    ['the item folder cannot be read', (dir) => close(join(dir, 'Item')), true],
    ['a folder in it cannot be read', (dir) => close(join(dir, 'Item/CD 2')), true],
    ['the library folder cannot be read', (dir) => close(dir), true]
  ]
  for (const mediaType of ['book', 'podcast'] as const) {
    for (const [name, breakIt, needsUser] of cases) {
      test.skipIf(needsUser && isRoot)(`${mediaType}: ${name}: NOTHING, no write, no event, a warning`, async () => {
        const s = await itemSetup(mediaType)
        const before = s.dump()
        breakIt(s.dir)
        try {
          expect(await s.scanner.scanLibraryItem(s.id)).toBe(ScanResult.NOTHING)
        } finally {
          for (const path of [s.dir, join(s.dir, 'Item'), join(s.dir, 'Item/CD 2')]) {
            try {
              chmodSync(path, 0o755)
            } catch {} // moved away
          }
        }
        expect(s.dump()).toEqual(before)
        expect(s.emitted()).toEqual([])
        expect(logs.warn).toHaveBeenCalledWith(logPrefix('WARN'), expect.stringContaining('[LibraryItemScanner] Library item "Item" could not be read completely'))
      })
    }
  }

  test('a file that cannot be looked up after the folder was listed: NOTHING, no write, no event', async () => {
    const s = await itemSetup()
    const before = s.dump()
    const file = join(s.dir, 'Item/CD 2/02.mp3')
    const { stat } = fsPromises
    const failing = spyOn(fsPromises, 'stat').mockImplementation(((path: string, options?: { bigint?: boolean }) =>
      path === file && options?.bigint ? Promise.reject(Object.assign(new Error('EIO: i/o error'), { code: 'EIO' })) : stat(path, options)) as never)
    try {
      expect(await s.scanner.scanLibraryItem(s.id)).toBe(ScanResult.NOTHING)
    } finally {
      failing.mockRestore()
    }
    expect(s.dump()).toEqual(before)
    expect(s.emitted()).toEqual([])
    expect(logs.warn).toHaveBeenCalledWith(logPrefix('WARN'), expect.stringContaining(`("${file}")`))
  })

  test('a podcast that its own scanner leaves alone: NOTHING, no write, no event', async () => {
    const s = await itemSetup('podcast')
    const before = s.dump()
    const { data } = await s.scanner.getLibraryItemScanData(join(s.dir, 'Item'), await s.library(), (await s.library()).folders[0]!, false)
    data!.libraryFiles.splice(0, 1) // the listing missed a file that is there
    spyOn(s.scanner, 'getLibraryItemScanData').mockResolvedValueOnce({ data, unreadPath: null })
    expect(await s.scanner.scanLibraryItem(s.id)).toBe(ScanResult.NOTHING)
    expect(s.dump()).toEqual(before)
    expect(s.emitted()).toEqual([])
  })
})

describe('files the watcher still waits for', () => {
  test('a new one is left out, one the item has stays', async () => {
    const s = await itemSetup('podcast')
    s.putMedia('Item/03.mp3')
    const pending = [join(s.dir, 'Item/01.mp3'), join(s.dir, 'Item/03.mp3')]
    replaceFile(pending[0]!)
    const ignore = spyOn(s.deps.ports.watcher, 'checkShouldIgnoreFilePath').mockImplementation((path) => pending.includes(path))
    const names = async () => (await s.tracks()).map((track) => track.metadata.filename).sort()

    await s.scanner.scanLibraryItem(s.id)
    expect(await names()).toEqual(['01.mp3', '02.mp3'])
    expect(logs.info).toHaveBeenCalledWith(logPrefix('INFO'), `[LibraryItemScanner] Skipping watcher pending file "${pending[1]}" during scan of library item path "${join(s.dir, 'Item')}"`)
    ignore.mockRestore()
    await s.scanner.scanLibraryItem(s.id)
    expect(await names()).toEqual(['01.mp3', '02.mp3', '03.mp3'])
  })
})

describe('scanLibraryItem with the details of the watcher', () => {
  test('a renamed folder: the item follows', async () => {
    const s = await itemSetup()
    renameSync(join(s.dir, 'Item'), join(s.dir, 'Renamed'))
    expect(await s.scanner.scanLibraryItem(s.id, { libraryFolderId: s.folderId, path: join(s.dir, 'Renamed'), relPath: 'Renamed', isFile: false })).toBe(ScanResult.UPDATED)
    const item = await s.item()
    expect([item.path, item.relPath, item.isMissing]).toEqual([join(s.dir, 'Renamed'), 'Renamed', false])
    expect((await s.tracks()).map((track) => track.metadata.path)).toEqual([join(s.dir, 'Renamed/01.mp3'), join(s.dir, 'Renamed/CD 2/02.mp3')])
  })

  test('the new path is gone but the item is where it was: left alone', async () => {
    const s = await itemSetup()
    const before = s.dump()
    expect(await s.scanner.scanLibraryItem(s.id, { libraryFolderId: s.folderId, path: join(s.dir, 'Renamed'), relPath: 'Renamed', isFile: false })).toBe(ScanResult.NOTHING)
    expect(s.dump()).toEqual(before)
  })
})

describe('a renamed item that cannot be read completely', () => {
  const renamed = (s: Awaited<ReturnType<typeof itemSetup>>) => ({ libraryFolderId: s.folderId, path: join(s.dir, 'Renamed'), relPath: 'Renamed', isFile: false })

  test.skipIf(isRoot).each(['book', 'podcast'] as const)('%s: a folder in it cannot be read: left alone, not missing', async (mediaType) => {
    const s = await itemSetup(mediaType)
    const before = s.dump()
    renameSync(join(s.dir, 'Item'), join(s.dir, 'Renamed'))
    chmodSync(join(s.dir, 'Renamed/CD 2'), 0)
    try {
      expect(await s.scanner.scanLibraryItem(s.id, renamed(s))).toBe(ScanResult.NOTHING)
    } finally {
      chmodSync(join(s.dir, 'Renamed/CD 2'), 0o755)
    }
    expect(s.dump()).toEqual(before)
    expect(s.emitted()).toEqual([])
    expect(await s.scanner.scanLibraryItem(s.id, renamed(s))).toBe(ScanResult.UPDATED)
    expect((await s.item()).relPath).toBe('Renamed')
  })

  test('both paths are gone: missing', async () => {
    const s = await itemSetup()
    renameSync(join(s.dir, 'Item'), join(s.dir, '.away'))
    expect(await s.scanner.scanLibraryItem(s.id, renamed(s))).toBe(ScanResult.UPDATED)
    const item = await s.item()
    expect([item.isMissing, item.relPath]).toEqual([true, 'Item'])
  })

  /** The item is said to have moved to another folder of the library, but is in neither. */
  test.each([
    ['its own library folder is empty', 'own', ScanResult.NOTHING],
    ['the other library folder is empty', 'other', ScanResult.NOTHING],
    ['both library folders hold files', 'none', ScanResult.UPDATED]
  ] as const)('moved to another library folder, both paths gone, and %s', async (_name, empty, result) => {
    const s = await itemSetup()
    const other = `${s.dir}-other`
    const now = new Date()
    const otherId = crypto.randomUUID()
    await s.deps.db.insert(libraryFolders).values({ id: otherId, path: other, libraryId: s.libraryId, createdAt: now, updatedAt: now })
    mkdirSync(other)
    if (empty !== 'other') writeFileSync(join(other, 'file'), '')
    if (empty === 'own') {
      renameSync(s.dir, `${s.dir}-away`)
      mkdirSync(s.dir)
    } else renameSync(join(s.dir, 'Item'), join(s.dir, '.away'))
    expect(await s.scanner.scanLibraryItem(s.id, { libraryFolderId: otherId, path: join(other, 'Item'), relPath: 'Item', isFile: false })).toBe(result)
    expect((await s.item()).isMissing).toBe(result === ScanResult.UPDATED)
  })
})

describe('an item that is a single file', () => {
  test('is added, rescanned as a file without details, and missing when deleted', async () => {
    const s = await itemSetup()
    s.putMedia('Single.m4b', 'tiny-chapters.m4b')
    const library = await s.library()
    const added = (await s.scanner.scanPotentialNewLibraryItem(join(s.dir, 'Single.m4b'), library, library.folders[0]!, true))!
    expect([added.relPath, added.isFile, added.libraryFiles!.map((lf) => lf.metadata.relPath)]).toEqual(['Single.m4b', true, ['Single.m4b']])

    expect(await s.scanner.scanLibraryItem(added.id)).toBe(ScanResult.UPTODATE)
    renameSync(join(s.dir, 'Single.m4b'), join(s.dir, '.away'))
    expect(await s.scanner.scanLibraryItem(added.id)).toBe(ScanResult.UPDATED)
    const item = (await s.deps.libraryItems.getExpandedById(added.id))!
    expect([item.isMissing, (item.media as BookExpanded).audioFiles!.length]).toEqual([true, 1])
  })
})

describe('scanPotentialNewLibraryItem', () => {
  test('adds a book and sends the new book count of an author who had one', async () => {
    const s = await setup()
    const scanner = new LibraryItemScanner(s.sc)
    s.putMedia('Author/One/01.mp3')
    await s.add('Author/One')
    s.calls.length = 0
    s.putMedia('Author/Two/01.mp3')
    const library = (await s.deps.libraries.findByIdWithFolders(s.libraryId))!
    const item = (await scanner.scanPotentialNewLibraryItem(join(s.dir, 'Author/Two'), library, library.folders[0]!, false))!
    expect(item.relPath).toBe('Author/Two')
    expect(s.events()).toEqual([{ event: 'authors_num_books_updated', data: { libraryId: s.libraryId, authors: [{ id: (item.media as BookExpanded).authors[0]!.id, numBooks: 2 }] } }])
    expect(wrongRecipients(s.calls)).toEqual([])
  })

  test('a podcast', async () => {
    const s = await itemSetup('podcast')
    s.putMedia('New/01.mp3')
    const library = await s.library()
    const item = (await s.scanner.scanPotentialNewLibraryItem(join(s.dir, 'New'), library, library.folders[0]!, false))!
    expect((item.media as PodcastExpanded).podcastEpisodes).toHaveLength(1)
  })

  test.each([['has no files', true], ['is gone', false]])('a folder that %s: null, nothing added', async (_name, exists) => {
    const s = await itemSetup()
    const before = s.dump()
    if (exists) mkdirSync(join(s.dir, 'New'))
    const library = await s.library()
    expect(await s.scanner.scanPotentialNewLibraryItem(join(s.dir, 'New'), library, library.folders[0]!, false)).toBeNull()
    expect(s.dump()).toEqual(before)
    expect(readdirSync(s.dir)).toContain('Item')
  })
})

describe('ScanService', () => {
  test('two scans of a podcast with a new file: one after the other, so its episode is added once', async () => {
    const s = await itemSetup('podcast')
    const service = new ScanService(s.sc.ctx)
    s.putMedia('Item/03.mp3')
    expect(await Promise.all([service.scanLibraryItem(s.id), service.scanLibraryItem(s.id)])).toEqual([ScanResult.UPDATED, ScanResult.UPTODATE])
    expect((await s.tracks()).map((track) => track.metadata.filename).sort()).toEqual(['01.mp3', '02.mp3', '03.mp3'])
  })

  test('a waiting scan counts as running and starts after the one before it, also when that rejects; other items do not wait', async () => {
    const s = await itemSetup()
    const service = new ScanService(s.sc.ctx)
    const [first, second] = [Promise.withResolvers<number>(), Promise.withResolvers<number>()]
    const started: string[] = []
    const scan = spyOn(LibraryItemScanner.prototype, 'scanLibraryItem').mockImplementation((id) => {
      started.push(id)
      if (id === 'b') return Promise.resolve(ScanResult.UPTODATE)
      return started.includes('b') ? second.promise : first.promise
    })
    try {
      const scans = [service.scanLibraryItem('a'), service.scanLibraryItem('a'), service.scanLibraryItem('b')]
      await scans[2]
      expect(started).toEqual(['a', 'b'])
      first.reject(new Error('broken'))
      await expect(scans[0]).rejects.toThrow('broken')
      expect(service.isScanningLibraryItem()).toBe(true)
      second.resolve(ScanResult.UPTODATE)
      expect(await scans[1]).toBe(ScanResult.UPTODATE)
      expect(started).toEqual(['a', 'b', 'a'])
      expect(service.isScanningLibraryItem()).toBe(false)
    } finally {
      scan.mockRestore()
    }
  })

  test('says while an item is scanned, also when the scan fails', async () => {
    const s = await itemSetup()
    const service = new ScanService(s.sc.ctx)
    expect(service.isScanningLibraryItem()).toBe(false)
    const scans = [service.scanLibraryItem(s.id), service.scanLibraryItem('nope')]
    expect(service.isScanningLibraryItem()).toBe(true)
    await scans[1]
    expect(service.isScanningLibraryItem()).toBe(true)
    expect(await scans[0]).toBe(ScanResult.UPTODATE)
    expect(service.isScanningLibraryItem()).toBe(false)

    spyOn(s.deps.libraries, 'findByIdWithFolders').mockRejectedValueOnce(new Error('broken'))
    await expect(service.scanLibraryItem(s.id)).rejects.toThrow('broken')
    expect(service.isScanningLibraryItem()).toBe(false)
  })
})
