import { Database } from 'bun:sqlite'
import { afterEach, describe, expect, setDefaultTimeout, setSystemTime, spyOn, test } from 'bun:test'
import { chmodSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync } from 'node:fs'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { books, libraries, libraryFolders, libraryItems, podcastEpisodes } from '../../src/db/schema'
import type { TaskJSON } from '../../src/ports'
import type { Task } from '../../src/realtime/task-service'
import { matchItems } from '../../src/scanner/item-matching'
import type { LibraryItemScanData } from '../../src/scanner/library-item-scan-data'
import { LibraryItemScanner } from '../../src/scanner/library-item-scanner'
import { LibraryScanner } from '../../src/scanner/library-scanner'
import { ScanService } from '../../src/scanner/scan-service'
import { ScanResult } from '../../src/scanner/types'
import type { LibraryItemExpanded } from '../../src/services/library-items'
import { SERVER_VERSION } from '../../src/version'
import { logPrefix, logs, useTempDir } from '../auth/helpers'
import { MEDIA, RecordingLog, root, setup, useScanRoot } from './scan-setup'

setDefaultTimeout(30_000) // starts the real ffmpeg and ffprobe
useTempDir()
useScanRoot()

type MediaType = 'book' | 'podcast'
const isRoot = process.getuid?.() === 0
const CANCELED = 'Task canceled by user'

async function scanSetup(mediaType: MediaType = 'book', librarySettings = {}) {
  const s = await setup({}, librarySettings, mediaType)
  const scanner = new LibraryScanner(s.sc, new LibraryItemScanner(s.sc), (_id, scan) => scan(), (_id, scan) => scan())
  const library = async () => (await s.deps.libraries.findByIdWithFolders(s.libraryId))!
  const scan = async (force = false) => scanner.scan(await library(), force)
  const events = () => s.calls.filter((c) => c.method === 'libraryItemsEmitter').map(({ args }) => [args[0] as string, (args[1] as LibraryItemExpanded[]).map((item) => item.relPath!)] as const)
  const tasks = (): TaskJSON[] => s.calls.filter((c) => c.method === 'taskFinished').map((c) => (c.args[0] as Task).toJSON())
  /** The last task, its results as `[added, updated, missing]`. */
  const lastTask = () => {
    const { isFinished, error, description, data } = tasks().at(-1)!
    const { added, updated, missing } = data.scanResults as Record<string, number>
    return { isFinished, error, description, results: [added, updated, missing] }
  }
  const rows = async () => (await s.deps.db.select().from(libraryItems).where(eq(libraryItems.libraryId, s.libraryId))).sort((a, b) => (a.relPath! < b.relPath! ? -1 : 1))
  /** relPath of every item, those that are missing with a `-` before it. */
  const items = async () => (await rows()).map((row) => (row.isMissing ? '-' : '') + row.relPath)
  const move = (from: string, to: string) => {
    mkdirSync(join(s.dir, to, '..'), { recursive: true })
    renameSync(join(s.dir, from), join(s.dir, to))
  }
  const addFolder = async () => {
    const now = new Date()
    const path = mkdtempSync(join(root, 'second-'))
    await s.deps.db.insert(libraryFolders).values({ id: crypto.randomUUID(), path, libraryId: s.libraryId, createdAt: now, updatedAt: now })
    return path
  }
  /** Books of one ebook each: nothing to probe. */
  const putEbooks = (count: number, content = 'x') => {
    for (let i = 1; i <= count; i++) s.put(`Book ${String(i).padStart(2, '0')}/book.pdf`, content)
  }
  /** Runs `then` when new item number `count` was scanned. */
  const afterNewItem = (count: number, then: () => void) => {
    const scanNew = s.sc.books.scanNewBookLibraryItem.bind(s.sc.books)
    spyOn(s.sc.books, 'scanNewBookLibraryItem').mockImplementation(async (...args) => {
      const item = await scanNew(...args)
      if (--count === 0) then()
      return item
    })
  }
  /** Runs `then` with what the next listing of a library folder found, before the scan goes on with it. */
  const afterListing = (then: (items: LibraryItemScanData[]) => Promise<void>) => {
    const target = scanner as unknown as { scanFolder(...args: unknown[]): Promise<{ items: LibraryItemScanData[] }> }
    const scanFolder = target.scanFolder.bind(scanner)
    spyOn(target, 'scanFolder').mockImplementationOnce(async (...args) => {
      const result = await scanFolder(...args)
      await then(result.items)
      return result
    })
  }
  const setRow = (id: string, values: Partial<typeof libraryItems.$inferInsert>) => s.deps.db.update(libraryItems).set(values).where(eq(libraryItems.id, id))
  const forget = () => void (s.calls.length = 0)
  return { ...s, scanner, library, scan, events, tasks, lastTask, rows, items, move, addFolder, putEbooks, afterNewItem, afterListing, setRow, forget }
}
const DONE = { isFinished: true, error: null, description: null }

describe('scan', () => {
  test('a library without folders: a warning, no task', async () => {
    const s = await scanSetup()
    await s.scanner.scan({ ...(await s.library()), folders: [] }, false)
    expect(logs.warn).toHaveBeenLastCalledWith(logPrefix('WARN'), '[LibraryScanner] Library has no folders to scan "Scanned"')
    expect(s.calls).toEqual([])
  })

  test('a second scan of the library while it is scanned is refused', async () => {
    const s = await scanSetup()
    s.putEbooks(1)
    const first = s.scan()
    await Bun.sleep(0)
    expect(s.scanner.isScanning(s.libraryId)).toBe(true)
    await s.scan()
    expect(logs.error).toHaveBeenLastCalledWith(logPrefix('ERROR'), `[LibraryScanner] Already scanning ${s.libraryId}`)
    await first
    expect(s.tasks()).toHaveLength(1)
    expect(s.scanner.isScanning(s.libraryId)).toBe(false)
  })

  test('23 new items: items_added with 10, 10 and 3; then the task, the library and one log file', async () => {
    const s = await scanSetup()
    s.putEbooks(23)
    await s.scan()
    expect(s.events().map(([event, paths]) => [event, paths.length])).toEqual([['items_added', 10], ['items_added', 10], ['items_added', 3]])
    const [created] = s.calls.filter((c) => c.method === 'createAndAddTask')
    expect(created!.args).toEqual(['library-scan', { text: 'Scanning "Scanned" library', key: 'MessageTaskScanningLibrary', subs: ['Scanned'] }, null, true, { libraryId: s.libraryId, libraryName: 'Scanned', libraryMediaType: 'book' }])
    expect(s.lastTask()).toEqual({ ...DONE, results: [23, 0, 0] })
    const library = await s.library()
    expect(library.lastScan!.valueOf()).toBeGreaterThan(Date.now() - 30_000)
    expect(library.lastScanVersion).toBe(SERVER_VERSION)
    expect(library.extraData).toEqual({ lastScanMetadataPrecedence: s.settings.metadataPrecedence })
    const dir = join(s.deps.config.metadataPath, 'logs/scans')
    const files = readdirSync(dir)
    expect(files).toHaveLength(1)
    expect(readFileSync(join(dir, files[0]!), 'utf8')).toContain('Scan completed. 23 Added | 0 Updated | 0 Missing')
  })

  test.each(['book', 'podcast'] as const)('%s: nothing changed: no event and no write to an item', async (mediaType) => {
    const s = await scanSetup(mediaType)
    s.putMedia('A/01.mp3')
    s.putMedia('B/01.mp3')
    await s.scan()
    s.forget()
    const before = s.dump()
    await s.scan()
    expect(s.dump()).toEqual(before)
    expect(s.events()).toEqual([])
    expect(s.lastTask()).toEqual({ ...DONE, results: [0, 0, 0] })
  })

  test('12 changed items: items_updated with 10 and 2', async () => {
    const s = await scanSetup()
    s.putEbooks(12)
    await s.scan()
    s.forget()
    s.putEbooks(12, 'other')
    await s.scan()
    expect(s.events().map(([event, paths]) => [event, paths.length])).toEqual([['items_updated', 10], ['items_updated', 2]])
    expect(s.lastTask().results).toEqual([0, 12, 0])
  })

  test('only the folder changed: saved and sent, the media is not scanned', async () => {
    const s = await scanSetup()
    s.putEbooks(1)
    await s.scan()
    s.forget()
    const rescan = spyOn(s.sc.books, 'rescanExistingBookLibraryItem')
    utimesSync(join(s.dir, 'Book 01'), 1000, 1000)
    await s.scan()
    expect((await s.rows())[0]!.mtime!.valueOf()).toBe(1_000_000)
    expect(s.events()).toEqual([['items_updated', ['Book 01']]])
    expect(rescan).not.toHaveBeenCalled()
  })

  test('another metadata precedence than in the last scan forces a rescan, once', async () => {
    const s = await scanSetup()
    s.putEbooks(2)
    await s.scan()
    const rescan = spyOn(s.sc.books, 'rescanExistingBookLibraryItem')
    const metadataPrecedence = ['absMetadata', 'folderStructure']
    await s.deps.db.update(libraries).set({ settings: { ...s.settings, metadataPrecedence } }).where(eq(libraries.id, s.libraryId))
    await s.scan()
    expect(rescan).toHaveBeenCalledTimes(2)
    expect((await s.library()).extraData).toEqual({ lastScanMetadataPrecedence: metadataPrecedence })
    await s.scan()
    expect(rescan).toHaveBeenCalledTimes(2)
  })

  test('a forced scan rescans unchanged items but counts and sends none', async () => {
    const s = await scanSetup()
    s.putEbooks(2)
    await s.scan()
    s.forget()
    const rescan = spyOn(s.sc.books, 'rescanExistingBookLibraryItem')
    await s.scan(true)
    expect(rescan).toHaveBeenCalledTimes(2)
    expect(s.events()).toEqual([])
    expect(s.lastTask().results).toEqual([0, 0, 0])
  })

  test('a book in the root folder is an item of its own; a folder called constructor or __proto__ is one like any other', async () => {
    const s = await scanSetup()
    s.put('Single.pdf', 'x')
    s.put('constructor/book.pdf', 'x')
    s.put('__proto__/book.pdf', 'x')
    await s.scan()
    expect((await s.rows()).map((row) => [row.relPath, row.isFile, row.title])).toEqual([['Single.pdf', true, 'Single'], ['__proto__', false, '__proto__'], ['constructor', false, 'constructor']])
  })

  test('authors left without books are removed at the end', async () => {
    const s = await scanSetup()
    s.put('Item/book.pdf', 'x')
    s.put('Item/metadata.json', JSON.stringify({ title: 'T', authors: ['Old Author'] }))
    await s.scan()
    s.forget()
    s.put('Item/metadata.json', JSON.stringify({ title: 'T', authors: ['New Author'] }))
    await s.scan()
    expect(s.calls.filter((c) => c.port === 'realtime').map((c) => c.args[0])).toEqual(['author_added', 'items_updated', 'author_removed'])
  })

  test('a stored audio file with an old inode is repaired although its item has not changed', async () => {
    const s = await scanSetup()
    s.putMedia('Item/01.mp3')
    await s.scan()
    const audioFile = (await s.book('Item')).audioFiles![0]!
    await s.deps.db.update(books).set({ audioFiles: [{ ...audioFile, ino: '1' }] }).where(eq(books.id, (await s.book('Item')).id))
    await s.scan()
    expect((await s.book('Item')).audioFiles).toEqual([audioFile])
  })
})

describe('unfinished uploads that a crash left', () => {
  afterEach(() => void setSystemTime())
  const leftover = () => `.${crypto.randomUUID()}.partial`
  const inTwoDays = () => setSystemTime(new Date(Date.now() + 48 * 60 * 60 * 1000))

  test('are removed wherever the scan lists files, once they are a day old', async () => {
    const { dir, scan, put, putEbooks, items } = await scanSetup()
    putEbooks(1)
    for (const folder of ['', 'Book 01', 'New Author/New Book']) put(join(folder, leftover()), 'half')
    const left = () => (readdirSync(dir, { recursive: true }) as string[]).filter((path) => path.endsWith('.partial'))
    await scan()
    expect(left()).toHaveLength(3)
    inTwoDays()
    await scan()
    expect(left()).toEqual([])
    expect(readdirSync(join(dir, 'Book 01'))).toEqual(['book.pdf'])
    expect(await items()).toEqual(['Book 01'])
  })

  test.skipIf(isRoot)('do not disturb the scan of a read-only library', async () => {
    const { dir, scan, put, putEbooks, lastTask } = await scanSetup()
    putEbooks(1)
    const name = leftover()
    put(join('Book 01', name), 'half')
    inTwoDays()
    chmodSync(join(dir, 'Book 01'), 0o555)
    try {
      await scan()
    } finally {
      chmodSync(join(dir, 'Book 01'), 0o755)
    }
    expect(lastTask()).toMatchObject({ error: null, results: [1, 0, 0] })
    expect(readdirSync(join(dir, 'Book 01')).sort()).toEqual([name, 'book.pdf'])
    expect(logs.error).not.toHaveBeenCalled()
    expect(logs.warn).toHaveBeenCalledWith(logPrefix('WARN'), expect.stringContaining(name))
  })
})

describe('missing items', () => {
  test.each(['book', 'podcast'] as const)('%s: a deleted folder is marked and sent once, and is found again', async (mediaType) => {
    const s = await scanSetup(mediaType)
    s.putMedia('A/01.mp3')
    s.putMedia('B/01.mp3')
    await s.scan()
    s.forget()
    s.move('A', '.away')
    await s.scan()
    expect(await s.items()).toEqual(['-A', 'B'])
    expect(s.events()).toEqual([['items_updated', ['A']]])
    expect((s.calls.find((c) => c.method === 'libraryItemsEmitter')!.args[1] as LibraryItemExpanded[])[0]!.isMissing).toBe(true)
    expect(s.lastTask().results).toEqual([0, 0, 1])

    s.forget()
    await s.scan()
    expect(s.events()).toEqual([])
    expect(s.lastTask().results).toEqual([0, 0, 1])

    s.move('.away', 'A')
    await s.scan()
    expect(await s.items()).toEqual(['A', 'B'])
    expect(s.events()).toEqual([['items_updated', ['A']]])
  })

  test('a podcast folder without episodes is not missing, a book folder without media is', async () => {
    for (const [mediaType, expected] of [['podcast', 'A'], ['book', '-A']] as const) {
      const s = await scanSetup(mediaType)
      s.putMedia('A/01.mp3')
      s.putMedia('B/01.mp3')
      await s.scan()
      rmSync(join(s.dir, 'A/01.mp3'))
      s.put('A/notes.txt', 'x')
      await s.scan()
      expect(await s.items()).toEqual([expected, 'B'])
      if (mediaType === 'podcast') expect((await s.deps.libraryItems.getExpandedById((await s.rowAt('A')).id))!.media).toMatchObject({ podcastEpisodes: [{ title: expect.any(String) }] })
    }
  })
})

describe('moved items', () => {
  test('a renamed folder keeps its item, by inode', async () => {
    const s = await scanSetup()
    s.putEbooks(2)
    await s.scan()
    const { id } = await s.rowAt('Book 01')
    s.forget()
    s.move('Book 01', 'Author/New Name')
    await s.scan()
    expect(await s.items()).toEqual(['Author/New Name', 'Book 02'])
    expect((await s.rowAt('Author/New Name')).id).toBe(id)
    expect(s.lastTask().results).toEqual([0, 1, 0])
  })

  test('a single file that gets a folder, and one that leaves it, keep their item', async () => {
    const s = await scanSetup()
    s.put('One.pdf', 'x')
    s.put('Two/Two.pdf', 'x')
    await s.scan()
    const ids = [(await s.rowAt('One.pdf')).id, (await s.rowAt('Two')).id]
    s.move('One.pdf', 'One/One.pdf')
    s.move('Two/Two.pdf', 'Two.pdf')
    rmSync(join(s.dir, 'Two'), { recursive: true })
    await s.scan()
    expect((await s.rows()).map((row) => [row.relPath, row.isFile, row.id])).toEqual([['One', false, ids[0]!], ['Two.pdf', true, ids[1]!]])
  })

  /** Files moved into a new folder, the old folder deleted: a new folder inode. */
  const moveFiles = (dir: string, from: string, to: string) => {
    mkdirSync(join(dir, to), { recursive: true })
    for (const name of readdirSync(join(dir, from))) renameSync(join(dir, from, name), join(dir, to, name))
    rmSync(join(dir, from), { recursive: true })
  }

  test.each(['book', 'podcast'] as const)('%s: files moved to a new folder keep their item by the inodes of the audio files (#5379)', async (mediaType) => {
    const s = await scanSetup(mediaType)
    s.putMedia('Old/01.mp3')
    s.putMedia('Old/02.mp3')
    s.putMedia('Other/01.mp3')
    await s.scan()
    const { id } = await s.rowAt('Old')
    const episodes = async () => (await s.deps.db.select({ id: podcastEpisodes.id }).from(podcastEpisodes)).map((row) => row.id)
    const before = await episodes()
    moveFiles(s.dir, 'Old', 'Author/New')
    await s.scan()
    expect(await s.items()).toEqual(['Author/New', 'Other'])
    expect((await s.rowAt('Author/New')).id).toBe(id)
    expect(await episodes()).toEqual(before)
  })

  test('not when a file was added, the old folder is still there, or two folders fit', async () => {
    const s = await scanSetup()
    for (const name of ['Added', 'Kept', 'Twice', 'Rest']) {
      s.putMedia(`${name}/01.mp3`)
      s.putMedia(`${name}/02.mp3`)
    }
    await s.scan()
    moveFiles(s.dir, 'Added', 'Added new')
    s.putMedia('Added new/03.mp3')
    moveFiles(s.dir, 'Kept', 'Kept new')
    mkdirSync(join(s.dir, 'Kept'))
    mkdirSync(join(s.dir, 'Twice copy')) // before `Twice` is deleted: ext4 would give it the free inode number, and so a match
    moveFiles(s.dir, 'Twice', 'Twice new')
    for (const name of ['01.mp3', '02.mp3']) linkSync(join(s.dir, 'Twice new', name), join(s.dir, 'Twice copy', name))
    await s.scan()
    expect(await s.items()).toEqual(['-Added', 'Added new', '-Kept', 'Kept new', 'Rest', '-Twice', 'Twice copy', 'Twice new'].sort((a, b) => (a.replace('-', '') < b.replace('-', '') ? -1 : 1)))
  })

  test('files moved into the folder of another item do not take that item\'s place', async () => {
    const s = await scanSetup()
    s.putMedia('A/01.mp3')
    s.putMedia('B/01.mp3')
    await s.scan()
    const { id } = await s.rowAt('B')
    rmSync(join(s.dir, 'B/01.mp3'))
    renameSync(join(s.dir, 'A/01.mp3'), join(s.dir, 'B/01.mp3'))
    rmSync(join(s.dir, 'A'), { recursive: true })
    await s.scan()
    expect(await s.items()).toEqual(['-A', 'B'])
    expect((await s.rowAt('B')).id).toBe(id)
  })
})

const swap = (dir: string, empty: boolean) => {
  renameSync(dir, `${dir}-away`)
  if (empty) mkdirSync(dir)
}

/** Another disk has the same numbers, and ext4 gives that of a deleted folder to the next new one. The tests write them into the database. */
describe('equal inode numbers', () => {
  test('a new folder or file with the number of a deleted item is a new item', async () => {
    const s = await scanSetup()
    s.put('Folder/book.pdf', 'x')
    s.put('Same size/book.pdf', 'x')
    s.put('Same file number/book.pdf', 'x')
    s.put('Single.pdf', 'x')
    await s.scan()
    const old = await s.rows()
    for (const { relPath } of old) s.move(relPath!, `.away/${relPath}`)
    s.put('New 1/book.pdf', 'other')
    s.put('New 2/book.pdf', 'x')
    s.put('New 3/book.pdf', 'other')
    s.put('New 4.pdf', 'other')
    const inode = (path: string) => String(statSync(join(s.dir, path)).ino)
    const withFileInode = (row: (typeof old)[number], ino: string) => row.libraryFiles!.map((file) => ({ ...file, ino }))
    const [folder, sameFileNumber, sameSize, single] = old
    await s.setRow(folder!.id, { ino: inode('New 1') })
    await s.setRow(sameSize!.id, { ino: inode('New 2') })
    await s.setRow(sameFileNumber!.id, { ino: inode('New 3'), libraryFiles: withFileInode(sameFileNumber!, inode('New 3/book.pdf')) })
    await s.setRow(single!.id, { ino: inode('New 4.pdf'), libraryFiles: withFileInode(single!, inode('New 4.pdf')) })
    await s.scan()
    expect(await s.items()).toEqual(['-Folder', 'New 1', 'New 2', 'New 3', 'New 4.pdf', '-Same file number', '-Same size', '-Single.pdf'])
    expect((await s.rows()).filter((row) => row.isMissing).map(({ id }) => id)).toEqual(old.map(({ id }) => id))
  })

  test('a new folder whose only audio file has the number of a deleted book\'s is a new item (#5379)', async () => {
    const s = await scanSetup()
    s.putMedia('Old/01.mp3')
    await s.scan()
    const old = await s.rowAt('Old')
    s.move('Old', '.away')
    s.putMedia('New/01.m4b', 'tiny-chapters.m4b')
    const ino = String(statSync(join(s.dir, 'New/01.m4b')).ino)
    await s.setRow(old.id, { libraryFiles: old.libraryFiles!.map((file) => ({ ...file, ino })) })
    await s.scan()
    expect(await s.items()).toEqual(['New', '-Old'])
  })

  test('a renamed folder keeps its item when one of its files is the same, others changed', async () => {
    const s = await scanSetup()
    s.put('Old/book.pdf', 'x')
    s.put('Old/notes.txt', 'x')
    await s.scan()
    const { id } = await s.rowAt('Old')
    s.move('Old', 'New')
    s.put('New/notes.txt', 'longer')
    await s.scan()
    expect((await s.rows()).map((row) => [row.id, row.relPath, row.isMissing])).toEqual([[id, 'New', false]])
  })

  test('a deleted item does not take the folder of an item that is still at its path', async () => {
    const s = await scanSetup()
    s.putEbooks(2)
    await s.scan()
    const [kept, deleted] = [await s.rowAt('Book 01'), await s.rowAt('Book 02')] // Book 02 was added first
    await s.setRow(deleted.id, { ino: kept.ino })
    s.move('Book 02', '.away')
    await s.scan()
    expect((await s.rows()).map(({ id, relPath, isMissing }) => [id, relPath, isMissing])).toEqual([[kept.id, 'Book 01', false], [deleted.id, 'Book 02', true]])
    expect(await s.rowAt('Book 01')).toEqual(kept)
  })

  test('items of a folder that is not mounted take neither a known nor a new item of another folder', async () => {
    const s = await scanSetup()
    const second = await s.addFolder()
    s.putEbooks(3)
    s.putMedia('Book 04/01.mp3')
    await s.scan()
    s.move('Book 01', `../${second.split('/').at(-1)}/Known`)
    await s.scan()
    expect(await s.items()).toEqual(['Book 02', 'Book 03', 'Book 04', 'Known'])
    await Bun.write(join(second, 'New/book.pdf'), 'another size')
    await Bun.write(join(second, 'New single/01.m4b'), Bun.file(join(MEDIA, 'tiny-chapters.m4b')))
    // Known by the folder's inode, a new one by the folder's, a new one by that of its only audio file (#5379).
    await s.setRow((await s.rowAt('Book 02')).id, { ino: (await s.rowAt('Known')).ino })
    await s.setRow((await s.rowAt('Book 03')).id, { ino: String(statSync(join(second, 'New')).ino) })
    const audio = await s.rowAt('Book 04')
    await s.setRow(audio.id, { ino: '1', libraryFiles: audio.libraryFiles!.map((file) => ({ ...file, ino: String(statSync(join(second, 'New single/01.m4b')).ino) })) })
    const before = await s.rows()
    swap(s.dir, true)
    await s.scan()
    expect(await s.items()).toEqual(['Book 02', 'Book 03', 'Book 04', 'Known', 'New', 'New single'])
    expect((await s.rows()).slice(0, 4)).toEqual(before)
    expect(s.lastTask()).toEqual({ ...DONE, results: [2, 0, 0] })
  })

  test('a move to another library folder of the same disk keeps the items, also when it leaves the first one empty', async () => {
    const s = await scanSetup()
    const second = await s.addFolder()
    s.putEbooks(1)
    s.put('Single.pdf', 'x')
    s.putMedia('Files/01.mp3')
    s.putMedia('Files/02.mp3')
    await s.scan()
    const ids = (await s.rows()).map(({ id }) => id)
    for (const name of ['Book 01', 'Single.pdf']) renameSync(join(s.dir, name), join(second, name))
    mkdirSync(join(second, 'Files'))
    for (const name of ['01.mp3', '02.mp3']) renameSync(join(s.dir, 'Files', name), join(second, 'Files', name))
    rmSync(join(s.dir, 'Files'), { recursive: true })
    await s.scan()
    const rows = await s.rows()
    expect(rows.map(({ id }) => id)).toEqual(ids)
    expect(rows.map(({ path }) => path)).toEqual(['Book 01', 'Files', 'Single.pdf'].map((name) => join(second, name)))
    expect(new Set(rows.map(({ libraryFolderId }) => libraryFolderId)).has(s.folderId)).toBe(false)
    expect(s.lastTask()).toEqual({ ...DONE, results: [0, 3, 0] })
  })
})

describe('changes while the folders are listed', () => {
  test('an item renamed on disk and in the database keeps its new path', async () => {
    const s = await scanSetup()
    s.putEbooks(1)
    await s.scan()
    const { id } = await s.rowAt('Book 01')
    s.afterListing(async () => {
      s.move('Book 01', 'Renamed')
      await s.setRow(id, { path: join(s.dir, 'Renamed'), relPath: 'Renamed' })
    })
    await s.scan()
    expect(await s.items()).toEqual(['Renamed'])
    expect(s.lastTask().results).toEqual([0, 0, 0])
  })

  test('items added meanwhile are neither missing nor added again', async () => {
    const s = await scanSetup()
    s.putEbooks(3)
    s.afterListing(async (items) => {
      const adding = new LibraryItemScanner(s.sc)
      for (const data of items.slice(0, 2)) await adding.scanNewLibraryItem(data, await s.library(), new RecordingLog())
      items.shift() // this one came after the listing
    })
    await s.scan()
    expect(await s.items()).toEqual(['Book 01', 'Book 02', 'Book 03'])
    expect(s.lastTask().results).toEqual([1, 0, 0])
  })
})

describe('folders that cannot be read (#5843)', () => {
  test('a library folder that is gone: the scan fails with a clear error, nothing changes, lastScan stays', async () => {
    const s = await scanSetup()
    const second = await s.addFolder()
    s.putEbooks(2)
    await s.scan()
    const before = [s.dump(), await s.library()]
    s.putEbooks(3)
    swap(second, false)
    await s.scan()
    expect([s.dump(), await s.library()]).toEqual(before)
    expect(s.lastTask()).toEqual({ isFinished: true, error: 'A folder of this library could not be read. Nothing was changed. See the server log.', description: null, results: [0, 0, 0] })
    expect(s.tasks().at(-1)!.isFailed).toBe(true)
    expect(logs.error).toHaveBeenCalledWith(logPrefix('ERROR'), expect.stringContaining('[LibraryScanner] Library scan'), expect.objectContaining({ message: expect.stringContaining(second) }))
    expect(s.scanner.isScanning(s.libraryId)).toBe(false)
  })

  test('an empty library folder that had items is not mounted: a warning, nothing missing; the other folder is scanned', async () => {
    const s = await scanSetup()
    const second = await s.addFolder()
    s.putEbooks(2)
    await s.scan()
    const before = await s.rows()
    swap(s.dir, true)
    mkdirSync(join(second, 'New'))
    await Bun.write(join(second, 'New/book.pdf'), 'x')
    await s.scan()
    expect(await s.items()).toEqual(['Book 01', 'Book 02', 'New'])
    expect((await s.rows()).slice(0, 2)).toEqual(before)
    expect(logs.warn).toHaveBeenCalledWith(logPrefix('WARN'), `[LibraryScanner] Library folder "${s.dir}" is empty, probably because it is not mounted - its items are left as they are`)
    expect(s.lastTask()).toEqual({ ...DONE, results: [1, 0, 0] })
  })

  test('an empty library folder without items is no reason to warn', async () => {
    const s = await scanSetup()
    await s.scan()
    expect(logs.warn).not.toHaveBeenCalledWith(logPrefix('WARN'), expect.stringContaining('not mounted'))
    expect(s.lastTask()).toEqual({ ...DONE, results: [0, 0, 0] })
  })

  test.skipIf(isRoot).each(['book', 'podcast'] as const)('%s: items at, above and below an unread path are left alone, also in a forced scan', async (mediaType) => {
    const s = await scanSetup(mediaType)
    for (const path of ['At/01.mp3', 'Above/01.mp3', 'Above/CD 2/02.mp3', 'Author/Below/01.mp3', 'Deleted/01.mp3', 'Fine/01.mp3']) s.putMedia(path)
    await s.scan()
    const before = await s.rows()
    s.move('Deleted', '.away')
    s.putMedia('Above/03.mp3')
    s.putMedia('Fine/02.mp3')
    const closed = ['At', 'Above/CD 2', 'Author'].map((path) => join(s.dir, path))
    for (const path of closed) chmodSync(path, 0)
    try {
      for (const force of [false, true]) await s.scan(force)
    } finally {
      for (const path of closed) chmodSync(path, 0o755)
    }
    const after = await s.rows()
    expect(after.filter((row) => ['At', 'Above', 'Author/Below'].includes(row.relPath!))).toEqual(before.filter((row) => ['At', 'Above', 'Author/Below'].includes(row.relPath!)))
    expect(await s.items()).toEqual(['Above', 'At', 'Author/Below', '-Deleted', 'Fine'])
    expect((await s.rowAt('Fine')).libraryFiles).toHaveLength(2)
    expect(logs.warn).toHaveBeenCalledWith(logPrefix('WARN'), expect.stringContaining(`at "${join(s.dir, 'At')}" could not be read completely - left as it is`))

    await s.scan()
    expect((await s.rowAt('Above')).libraryFiles).toHaveLength(3)
  })

  test.skipIf(isRoot)('a folder inside an item that is left alone does not become an item', async () => {
    const s = await scanSetup()
    s.putMedia('Item/01.mp3')
    s.putMedia('Item/Extra/02.mp3')
    await s.scan()
    expect(await s.items()).toEqual(['Item'])
    // As a file that cannot be looked up: the listing has only the one in `Extra`.
    const fsPromises = await import('node:fs/promises')
    const { stat } = fsPromises
    const file = join(s.dir, 'Item/01.mp3')
    const failing = spyOn(fsPromises, 'stat').mockImplementation(((path: string, options?: never) => (path === file ? Promise.reject(Object.assign(new Error('EIO: i/o error'), { code: 'EIO' })) : stat(path, options))) as never)
    try {
      await s.scan()
    } finally {
      failing.mockRestore()
    }
    expect(await s.items()).toEqual(['Item'])
    expect((await s.rowAt('Item')).libraryFiles).toHaveLength(2)
  })

  test.each(['book', 'podcast'] as const)('%s: a new item is added without the files that cannot be looked up, and not at all when none is left', async (mediaType) => {
    const s = await scanSetup(mediaType)
    for (const path of ['Part/a.mp3', 'Part/b.mp3', 'None/b.mp3']) s.putMedia(path)
    const fsPromises = await import('node:fs/promises')
    const { stat } = fsPromises
    // The listing looks a file up once; the lookup after it fails.
    const listed = new Set<string>()
    const isListed = (path: string) => listed.has(path) || !listed.add(path)
    const failing = spyOn(fsPromises, 'stat').mockImplementation(((path: string, options?: never) => (path.endsWith('b.mp3') && isListed(path) ? Promise.reject(Object.assign(new Error('EIO: i/o error'), { code: 'EIO' })) : stat(path, options))) as never)
    try {
      await s.scan()
    } finally {
      failing.mockRestore()
    }
    expect((await s.rows()).map(({ relPath, libraryFiles }) => [relPath, libraryFiles!.map((file) => file.metadata.filename)])).toEqual([['Part', ['a.mp3']]])
    await s.scan()
    expect((await s.rows()).map(({ relPath, libraryFiles }) => [relPath, libraryFiles!.length])).toEqual([['None', 1], ['Part', 2]])
  })
})

describe('an item that fails', () => {
  test('is logged and skipped, known or new; the scan goes on and the next one tries again', async () => {
    const s = await scanSetup()
    s.putEbooks(3)
    await s.scan()
    s.forget()
    s.putEbooks(5, 'other')
    const before = await s.rowAt('Book 02')
    const { rescanExistingBookLibraryItem: rescan, scanNewBookLibraryItem: scanNew } = s.sc.books
    const broken = [
      spyOn(s.sc.books, 'rescanExistingBookLibraryItem').mockImplementation((existing, ...args) => (existing.relPath === 'Book 02' ? Promise.reject(new Error('bad item')) : rescan.call(s.sc.books, existing, ...args))),
      spyOn(s.sc.books, 'scanNewBookLibraryItem').mockImplementation((data, ...args) => (data.relPath === 'Book 04' ? Promise.reject(new Error('bad item')) : scanNew.call(s.sc.books, data, ...args)))
    ]
    await s.scan()
    for (const spy of broken) spy.mockRestore()
    expect(await s.rowAt('Book 02')).toEqual(before)
    expect(await s.items()).toEqual(['Book 01', 'Book 02', 'Book 03', 'Book 05'])
    expect(s.lastTask()).toEqual({ ...DONE, results: [1, 2, 0] })
    for (const name of ['Book 02', 'Book 04']) expect(logs.error).toHaveBeenCalledWith(logPrefix('ERROR'), `[LibraryScanner] Failed to scan "${name}" at "${join(s.dir, name)}" - skipping it`, expect.objectContaining({ message: 'bad item' }))

    await s.scan()
    expect(await s.items()).toEqual(['Book 01', 'Book 02', 'Book 03', 'Book 04', 'Book 05'])
    expect(s.lastTask().results).toEqual([1, 1, 0])
  })

  test('SQLITE_BUSY ends neither the scan nor the process (#5349)', async () => {
    const s = await scanSetup()
    s.putEbooks(2)
    await s.scan()
    s.putEbooks(3, 'other')
    s.deps.sqlite.run('PRAGMA busy_timeout = 0')
    const other = new Database(s.deps.config.dbPath)
    other.run('BEGIN IMMEDIATE')
    try {
      await s.scan()
    } finally {
      other.run('ROLLBACK')
      other.close()
    }
    expect(logs.error).toHaveBeenCalledWith(logPrefix('ERROR'), expect.stringContaining('Failed to scan "Book 01"'), expect.objectContaining({ message: expect.stringContaining('locked') }))
    expect(logs.error).toHaveBeenCalledWith(logPrefix('ERROR'), expect.stringContaining('Failed to scan "Book 03"'), expect.anything())
    expect(s.lastTask()).toMatchObject({ isFinished: true, error: 'Failed' }) // the library row could not be saved either
    expect(s.scanner.isScanning(s.libraryId)).toBe(false)

    await s.scan()
    expect(s.lastTask()).toEqual({ ...DONE, results: [1, 2, 0] })
  })

  test('a missing item that could not be saved is not counted as missing', async () => {
    const s = await scanSetup()
    s.putEbooks(2)
    await s.scan()
    s.move('Book 01', '.away')
    s.deps.sqlite.run('PRAGMA busy_timeout = 0')
    const other = new Database(s.deps.config.dbPath)
    other.run('BEGIN IMMEDIATE')
    try {
      await s.scan()
    } finally {
      other.run('ROLLBACK')
      other.close()
    }
    expect(s.lastTask().results).toEqual([0, 0, 0])
    await s.scan()
    expect(s.lastTask().results).toEqual([0, 0, 1])
  })

  test('the scan ends when its library was deleted', async () => {
    const s = await scanSetup()
    s.putEbooks(30)
    s.afterNewItem(3, () => s.deps.sqlite.run('DELETE FROM libraries WHERE id = ?', [s.libraryId]))
    const scanNew = spyOn(s.sc.books, 'scanNewBookLibraryItem')
    await s.scan()
    expect(scanNew).toHaveBeenCalledTimes(4)
    expect(s.tasks().at(-1)).toMatchObject({ isFinished: true, isFailed: true, error: 'Failed' })
    expect(logs.error).toHaveBeenCalledTimes(1)
    expect(s.scanner.isScanning(s.libraryId)).toBe(false)
  })

  test('an item deleted, or moved by another scan, after the folders were listed is left alone', async () => {
    const s = await scanSetup()
    s.putEbooks(3)
    await s.scan()
    s.forget()
    s.putEbooks(3, 'other')
    const { id } = await s.rowAt('Book 02')
    const rescan = s.sc.books.rescanExistingBookLibraryItem.bind(s.sc.books)
    // The listing, and so the rows, start with the last folder: Book 03 is scanned first.
    spyOn(s.sc.books, 'rescanExistingBookLibraryItem').mockImplementationOnce(async (...args) => {
      await s.deps.db.delete(libraryItems).where(eq(libraryItems.id, id))
      await s.deps.db.update(libraryItems).set({ path: '/elsewhere' }).where(eq(libraryItems.id, (await s.rowAt('Book 01')).id))
      return rescan(...args)
    })
    await s.scan()
    expect(s.lastTask()).toEqual({ ...DONE, results: [0, 1, 0] })
    expect((await s.rows()).map((row) => row.path)).toEqual(['/elsewhere', join(s.dir, 'Book 03')])
    expect(logs.error).not.toHaveBeenCalled()
  })
})

describe('cancel', () => {
  test('between new items: the next one is not scanned, the task is canceled, lastScan stays', async () => {
    const s = await scanSetup()
    s.putEbooks(5)
    s.afterNewItem(3, () => s.scanner.setCancelLibraryScan(s.libraryId))
    await s.scan()
    expect(await s.items()).toHaveLength(3)
    expect(s.lastTask()).toEqual({ isFinished: true, error: null, description: CANCELED, results: [3, 0, 0] })
    expect(s.events()).toEqual([]) // as legacy: the items of an unfinished chunk are not sent
    expect((await s.library()).lastScan).toBeNull()
    expect(s.scanner.isScanning(s.libraryId)).toBe(false)
    expect(s.scanner.isScanCanceled(s.libraryId)).toBe(false)

    await s.scan()
    expect(await s.items()).toHaveLength(5)
  })

  test('between known items', async () => {
    const s = await scanSetup()
    s.putEbooks(5)
    await s.scan()
    s.putEbooks(5, 'other')
    const rescan = s.sc.books.rescanExistingBookLibraryItem.bind(s.sc.books)
    spyOn(s.sc.books, 'rescanExistingBookLibraryItem').mockImplementationOnce((...args) => {
      s.scanner.setCancelLibraryScan(s.libraryId)
      return rescan(...args)
    })
    await s.scan()
    expect(s.lastTask()).toMatchObject({ description: CANCELED, results: [0, 1, 0] })
  })

  test('while items are matched by inode', async () => {
    const s = await scanSetup()
    s.putEbooks(5)
    await s.scan()
    for (let i = 1; i <= 5; i++) s.move(`Book 0${i}`, `Renamed ${i}`)
    let checks = 0
    const matches = await matchItems(s.deps.db, await s.rows(), new Set(await s.found()), new RecordingLog(), () => ++checks > 2)
    expect(matches.size).toBe(2)
  })

  test('a library that is not scanned cannot be canceled; a match-all marks its own', async () => {
    const { scanner } = await scanSetup()
    scanner.setCancelLibraryScan('lib')
    expect(scanner.isScanCanceled('lib')).toBe(false)
    scanner.addScanning('lib')
    expect(scanner.isScanning('lib')).toBe(true)
    scanner.setCancelLibraryScan('lib')
    expect(scanner.isScanCanceled('lib')).toBe(true)
    scanner.removeScanning('lib')
    expect([scanner.isScanning('lib'), scanner.isScanCanceled('lib')]).toEqual([false, false])
  })
})

describe('ScanService', () => {
  async function serviceSetup(mediaType: MediaType = 'book') {
    const s = await scanSetup(mediaType)
    const service = new ScanService(s.sc.ctx)
    return { ...s, service, scan: async () => service.scan(await s.library(), false) }
  }

  test('stop during a scan cancels it between items and resolves after it; later scans are refused', async () => {
    const s = await serviceSetup()
    s.putEbooks(23)
    let stopped: Promise<void> | undefined
    const { getExpandedById } = s.deps.libraryItems
    let loaded = 0
    // Loaded once at the end of each new item.
    spyOn(s.sc.ctx.libraryItems, 'getExpandedById').mockImplementation((id) => {
      if (++loaded === 3) stopped = s.service.stop()
      return getExpandedById.call(s.deps.libraryItems, id)
    })
    s.service.addScanning('match-all')
    const scan = s.scan()
    while (!stopped) await Bun.sleep(1)
    await stopped
    expect(s.lastTask()).toMatchObject({ description: CANCELED, results: [3, 0, 0] })
    expect(s.service.isScanning(s.libraryId)).toBe(false)
    expect(s.service.isScanCanceled('match-all')).toBe(true)
    await scan

    await s.scan()
    expect(s.tasks()).toHaveLength(1)
    const { id } = (await s.rows())[0]!
    expect(await s.service.scanLibraryItem(id)).toBe(ScanResult.NOTHING)
  })

  test('stop does not wait longer than its limit, and at once when nothing runs', async () => {
    const s = await serviceSetup()
    s.service.stopTimeoutMs = 50
    s.putEbooks(1)
    let release = () => {}
    spyOn(s.sc.ctx.libraryItems, 'getExpandedById').mockImplementation(() => new Promise((resolve) => (release = () => resolve(null))))
    const scan = s.scan()
    while (!(await s.items()).length) await Bun.sleep(1)
    const started = Date.now()
    await s.service.stop()
    expect(Date.now() - started).toBeWithin(40, 1000)
    release()
    await scan
    await new ScanService(s.sc.ctx).stop()
  })

  test('a scan of one item and a library scan do not both add a podcast\'s new episode', async () => {
    const s = await serviceSetup('podcast')
    s.putMedia('Podcast/01.mp3')
    await s.scan()
    const { id } = await s.rowAt('Podcast')
    s.putMedia('Podcast/02.mp3')
    const scan = s.scan()
    await Promise.all([scan, s.service.scanLibraryItem(id), s.service.scanLibraryItem(id)])
    const titles = await s.deps.db.select({ audioFile: podcastEpisodes.audioFile }).from(podcastEpisodes).innerJoin(libraryItems, eq(libraryItems.mediaId, podcastEpisodes.podcastId)).where(eq(libraryItems.id, id))
    expect(titles.map(({ audioFile }) => audioFile!.metadata.filename).sort()).toEqual(['01.mp3', '02.mp3'])
  })
})
