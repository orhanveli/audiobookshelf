import { describe, expect, setDefaultTimeout, spyOn, test } from 'bun:test'
import { linkSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { libraries, libraryFolders, libraryItems, podcastEpisodes } from '../../src/db/schema'
import type { PendingFileUpdate, TaskHandle } from '../../src/ports'
import { ScanService } from '../../src/scanner/scan-service'
import type { LibraryItemExpanded } from '../../src/services/library-items'
import { WatcherService } from '../../src/watcher-cron/watcher-service'
import { logPrefix, logs, useTempDir } from '../auth/helpers'
import { root, setup, useScanRoot } from './scan-setup'

setDefaultTimeout(30_000) // starts the real ffmpeg and ffprobe
useTempDir()
useScanRoot()

const FAILED = { error: 'Failed', errorKey: 'MessageTaskFailed', isFailed: true, isFinished: true }

async function batchSetup(mediaType: 'book' | 'podcast' = 'book', librarySettings = {}) {
  const s = await setup({}, librarySettings, mediaType)
  const service = new ScanService(s.sc.ctx)
  const newTask = () => s.deps.ports.tasks.createAndAddTask('watcher-scan', { text: 'Scanning file changes', key: '' }, null, true, { libraryId: s.libraryId })
  const updates = (...paths: string[]): PendingFileUpdate[] => paths.map((path) => ({ path: join(s.dir, path), relPath: `/${path}`, folderId: s.folderId, libraryId: s.libraryId, type: 'added' }))
  const batch = async (...paths: string[]) => {
    const task = newTask()
    await service.scanFilesChanged(updates(...paths), task)
    return task.toJSON()
  }
  const text = async (...paths: string[]) => ((await batch(...paths)).data.scanResults as { text: string }).text
  const rows = async () => (await s.deps.db.select().from(libraryItems).where(eq(libraryItems.libraryId, s.libraryId))).sort((a, b) => (a.relPath! < b.relPath! ? -1 : 1))
  /** relPath of every item, those that are missing with a `-` before it. */
  const items = async () => (await rows()).map((row) => (row.isMissing ? '-' : '') + row.relPath)
  const events = () => s.calls.filter((c) => c.method === 'libraryItemEmitter').map(({ args }) => `${args[0]} ${(args[1] as LibraryItemExpanded).relPath}`)
  const finished = () => s.calls.filter((c) => c.method === 'taskFinished').map((c) => c.args[0] as TaskHandle)
  const library = async () => (await s.deps.libraries.findByIdWithFolders(s.libraryId))!
  const scan = async () => service.scan(await library(), false)
  const setRow = (id: string, values: Partial<typeof libraryItems.$inferInsert>) => s.deps.db.update(libraryItems).set(values).where(eq(libraryItems.id, id))
  const inode = (path: string) => String(statSync(join(s.dir, path)).ino)
  const move = (from: string, to: string) => {
    mkdirSync(join(s.dir, to, '..'), { recursive: true })
    renameSync(join(s.dir, from), join(s.dir, to))
  }
  /** The files into a new folder, the old folder deleted: a new folder inode. */
  const moveFiles = (from: string, to: string) => {
    mkdirSync(join(s.dir, to), { recursive: true })
    for (const name of readdirSync(join(s.dir, from))) renameSync(join(s.dir, from, name), join(s.dir, to, name))
    rmSync(join(s.dir, from), { recursive: true })
  }
  /** A second library with a folder of its own, and the update of one file in it. */
  const secondLibrary = async () => {
    const now = new Date()
    const [id, folderId] = [crypto.randomUUID() as string, crypto.randomUUID() as string]
    const dir = mkdtempSync(join(root, 'second-'))
    await s.deps.db.insert(libraries).values({ id, name: 'Second', mediaType, settings: s.settings, createdAt: now, updatedAt: now })
    await s.deps.db.insert(libraryFolders).values({ id: folderId, path: dir, libraryId: id, createdAt: now, updatedAt: now })
    const update = (path: string): PendingFileUpdate => ({ path: join(dir, path), relPath: `/${path}`, folderId, libraryId: id, type: 'added' })
    return { id, dir, update }
  }
  /** Holds the next new book back, before it is added. */
  const holdNewBook = () => {
    const [reached, release] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()]
    const scanNew = s.sc.books.constructor.prototype.scanNewBookLibraryItem
    const spy = spyOn(s.sc.books.constructor.prototype, 'scanNewBookLibraryItem').mockImplementationOnce(async function (this: unknown, ...args: unknown[]) {
      reached.resolve()
      await release.promise
      return scanNew.apply(this, args)
    })
    return { reached: reached.promise, release: release.resolve, restore: () => spy.mockRestore() }
  }
  return { ...s, service, newTask, updates, batch, text, rows, items, events, finished, library, scan, setRow, inode, move, moveFiles, secondLibrary, holdNewBook }
}

describe('what a batch does', () => {
  test('a new folder is added, sent, and counted in the finished task', async () => {
    const s = await batchSetup()
    s.putMedia('Author/New Book/01.mp3')
    const task = await s.batch('Author/New Book/01.mp3')
    expect(await s.items()).toEqual(['Author/New Book'])
    expect(s.events()).toEqual(['item_added Author/New Book'])
    expect(task).toMatchObject({ isFinished: true, isFailed: false, error: null, description: null })
    expect(task.data).toEqual({ libraryId: s.libraryId, scanResults: { added: 1, updated: 0, removed: 0, text: '1 added', elapsed: expect.any(Number) } })
    expect(s.finished()).toHaveLength(1)
  })

  test('a changed item is updated; the same batch again has nothing to do', async () => {
    const s = await batchSetup()
    s.put('Book/book.pdf', 'x')
    await s.scan()
    s.put('Book/book.pdf', 'other')
    expect(await s.text('Book/book.pdf')).toBe('1 updated')
    expect(s.events()).toEqual(['item_updated Book'])
    expect(await s.text('Book/book.pdf')).toBe('No changes needed')
  })

  test('a file in a folder below an item belongs to that item', async () => {
    const s = await batchSetup()
    s.putMedia('Book/01.mp3')
    await s.scan()
    s.putMedia('Book/Extra/Deep/02.mp3')
    expect(await s.text('Book/Extra/Deep/02.mp3')).toBe('1 updated')
    expect(await s.items()).toEqual(['Book'])
    expect((await s.book('Book')).audioFiles).toHaveLength(2)
  })

  test('a deleted item is marked as missing once, its tracks stay, and the issues of the library are counted', async () => {
    const s = await batchSetup()
    s.putMedia('Gone/01.mp3')
    s.putMedia('Kept/01.mp3')
    await s.scan()
    s.move('Gone', '.away')
    expect(await s.text('Gone/01.mp3')).toBe('1 missing')
    expect(await s.items()).toEqual(['-Gone', 'Kept'])
    expect((await s.book('Gone')).audioFiles).toHaveLength(1)
    expect(s.events()).toEqual(['item_updated Gone'])
    expect(s.deps.filterData.get(s.libraryId)!.numIssues).toBe(1)
    expect(await s.text('Gone/01.mp3')).toBe('No changes needed')
  })

  test('nothing is missing when the library folder is empty, as an unmounted share leaves it', async () => {
    const s = await batchSetup()
    s.put('Book/book.pdf', 'x')
    await s.scan()
    s.move('Book', `../${s.dir.split('/').at(-1)}-away`)
    expect(await s.text('Book/book.pdf')).toBe('No changes needed')
    expect(await s.items()).toEqual(['Book'])
  })

  test('files that are no item: deleted again, no media, in a parent folder of an item, no audio in an audiobooks only library', async () => {
    const s = await batchSetup()
    s.put('Author/Book/book.pdf', 'x')
    await s.scan()
    s.put('Author/cover.jpg', 'x')
    s.put('notes.txt', 'x')
    expect(await s.text('Never/book.pdf', 'Author/cover.jpg', 'notes.txt')).toBe('No changes needed')
    await s.deps.db.update(libraries).set({ settings: { ...s.settings, audiobooksOnly: true } }).where(eq(libraries.id, s.libraryId))
    s.put('Comic/cover.jpg', 'x')
    expect(await s.text('Comic/cover.jpg')).toBe('No changes needed')
    expect(await s.items()).toEqual(['Author/Book'])
  })

  test('a % or _ in a folder name is no wildcard when parent folders are looked up', async () => {
    const s = await batchSetup()
    s.put('Vol 10/Book/book.pdf', 'x')
    await s.scan()
    s.put('Vol 1_/book.pdf', 'x')
    s.put('Vol%/book.pdf', 'x')
    expect(await s.text('Vol 1_/book.pdf', 'Vol%/book.pdf')).toBe('2 added')
  })

  test('files moved from an item to its parent folder: the item is scanned, the parent does not become one', async () => {
    const s = await batchSetup()
    s.putMedia('Author/Book/01.mp3')
    s.putMedia('Author/Book/02.mp3')
    await s.scan()
    s.move('Author/Book/02.mp3', 'Author/02.mp3')
    expect(await s.text('Author/02.mp3', 'Author/Book/02.mp3')).toBe('1 updated')
    expect(await s.items()).toEqual(['Author/Book'])
    expect((await s.book('Author/Book')).audioFiles).toHaveLength(1)
  })

  test('a book file beside changed and new books, on two levels: each of these is scanned', async () => {
    const s = await batchSetup()
    const known = ['A', 'B', 'Series/C'].map((name) => `Author/${name}/book.pdf`)
    const added = ['N1', 'N2', 'New Series/N3', 'New Series/N4'].map((name) => `Author/${name}/book.pdf`)
    for (const path of known) s.put(path, 'x')
    await s.scan()
    for (const path of known) s.put(path, 'other')
    for (const path of ['Author/stray.pdf', 'Author/Series/stray.pdf', ...added]) s.put(path, 'x')
    expect(await s.text('Author/stray.pdf', 'Author/Series/stray.pdf', ...known, ...added)).toBe('4 added, 3 updated')
    expect(await s.items()).toEqual([...known, ...added].map((path) => path.replace('/book.pdf', '')).sort())
  })

  test('a changed book in a folder called CD 1, with another book file beside it', async () => {
    const s = await batchSetup()
    s.put('Author/A/book.pdf', 'x')
    s.put('Author/CD 1/book.pdf', 'x')
    await s.batch('Author/A/book.pdf')
    const now = await s.rowAt('Author/A')
    await s.setRow(now.id, { path: join(s.dir, 'Author/CD 1'), relPath: 'Author/CD 1' }) // a new one would be taken for a part of `Author`
    s.put('Author/stray.pdf', 'x')
    expect(await s.text('Author/stray.pdf', 'Author/CD 1/book.pdf')).toBe('1 updated')
    expect((await s.rows()).map((row) => [row.id, row.relPath])).toEqual([[now.id, 'Author/CD 1']])
  })

  test.each(['constructor', '__proto__'])('a folder called %s is one like any other, new and known', async (name) => {
    const s = await batchSetup()
    s.put(`${name}/book.pdf`, 'x')
    s.put(`${name}.pdf`, 'x')
    expect(await s.text(`${name}/book.pdf`, `${name}.pdf`)).toBe('2 added')
    s.put(`${name}/book.pdf`, 'other')
    expect(await s.text(`${name}/book.pdf`)).toBe('1 updated')
    expect((await s.rows()).map((row) => [row.relPath, row.isFile])).toEqual([[name, false], [`${name}.pdf`, true]])
  })

  test('a file that is still downloading does not become an episode; the scan after the download adds it', async () => {
    const s = await batchSetup('podcast')
    s.deps.ports.watcher = new WatcherService(s.sc.ctx)
    s.putMedia('Podcast/01.mp3')
    await s.scan()
    s.putMedia('Podcast/02.mp3')
    s.put('Podcast/03.mp3', 'cut') // as the download service leaves it while it writes
    const episodes = async () => (await s.deps.db.select({ file: podcastEpisodes.audioFile }).from(podcastEpisodes).innerJoin(libraryItems, eq(libraryItems.mediaId, podcastEpisodes.podcastId)).where(eq(libraryItems.libraryId, s.libraryId))).map(({ file }) => file!.metadata.filename).sort()
    s.deps.ports.watcher.ignoreDownloadingPath(join(s.dir, 'Podcast/03.mp3'))
    expect(await s.text('Podcast/02.mp3', 'Podcast/03.mp3')).toBe('1 updated')
    expect(await episodes()).toEqual(['01.mp3', '02.mp3'])
    s.putMedia('Podcast/03.mp3')
    s.deps.ports.watcher.unignoreDownloadingPath(join(s.dir, 'Podcast/03.mp3'))
    expect(await s.text('Podcast/03.mp3')).toBe('1 updated')
    expect(await episodes()).toEqual(['01.mp3', '02.mp3', '03.mp3'])
  })
})

describe('moved items', () => {
  test('a renamed folder keeps its item', async () => {
    const s = await batchSetup()
    s.put('Author/Book Solo/book.pdf', 'x')
    await s.scan()
    const { id } = await s.rowAt('Author/Book Solo')
    s.move('Author/Book Solo', 'Author/Book Solo 2')
    expect(await s.text('Author/Book Solo 2/book.pdf')).toBe('1 updated')
    expect((await s.rows()).map((row) => [row.id, row.relPath, row.path])).toEqual([[id, 'Author/Book Solo 2', join(s.dir, 'Author/Book Solo 2')]])
    expect(s.events()).toEqual(['item_updated Author/Book Solo 2'])
  })

  test('a rename that comes as deleted and added keeps its item too', async () => {
    const s = await batchSetup()
    s.put('Old/book.pdf', 'x')
    await s.scan()
    const { id } = await s.rowAt('Old')
    s.move('Old', 'New')
    await s.batch('Old/book.pdf', 'New/book.pdf')
    expect((await s.rows()).map((row) => [row.id, row.relPath, row.isMissing])).toEqual([[id, 'New', false]])
  })

  test('a single file that gets a folder, and one that leaves it, keep their item', async () => {
    const s = await batchSetup()
    s.put('Loose.pdf', 'x')
    s.put('Two/Two.pdf', 'x')
    await s.scan()
    const ids = [(await s.rowAt('Loose.pdf')).id, (await s.rowAt('Two')).id]
    s.move('Loose.pdf', 'Loose/Loose.pdf')
    s.move('Two/Two.pdf', 'Two.pdf')
    rmSync(join(s.dir, 'Two'), { recursive: true })
    expect(await s.text('Loose/Loose.pdf', 'Two.pdf')).toBe('2 updated')
    expect((await s.rows()).map((row) => [row.relPath, row.isFile, row.id])).toEqual([['Loose', false, ids[0]!], ['Two.pdf', true, ids[1]!]])
  })

  test('an item goes to another folder of its library', async () => {
    const s = await batchSetup()
    s.put('Book/book.pdf', 'x')
    s.put('Rest/book.pdf', 'x')
    await s.scan()
    const { id } = await s.rowAt('Book')
    const now = new Date()
    const [folderId, dir] = [crypto.randomUUID() as string, mkdtempSync(join(root, 'folder-'))]
    await s.deps.db.insert(libraryFolders).values({ id: folderId, path: dir, libraryId: s.libraryId, createdAt: now, updatedAt: now })
    renameSync(join(s.dir, 'Book'), join(dir, 'Book'))
    await s.service.scanFilesChanged([{ path: join(dir, 'Book/book.pdf'), relPath: '/Book/book.pdf', folderId, libraryId: s.libraryId, type: 'added' }], s.newTask())
    expect(await s.rowAt('Book')).toMatchObject({ id, path: join(dir, 'Book'), libraryFolderId: folderId })
  })

  test('a new folder or file with only the inode number of a deleted item is a new item', async () => {
    const s = await batchSetup()
    for (const path of ['Folder/book.pdf', 'Single.pdf', 'Third/book.pdf', 'Rest/book.pdf']) s.put(path, 'x')
    await s.scan()
    const [folder, , single, third] = await s.rows()
    for (const path of ['Folder', 'Single.pdf', 'Third']) s.move(path, `.away/${path}`)
    s.put('New 1/book.pdf', 'other')
    s.put('New 2.pdf', 'other')
    s.put('New 3/book.pdf', 'x') // the size fits, the inode of the file does not
    await s.setRow(folder!.id, { ino: s.inode('New 1') })
    await s.setRow(single!.id, { ino: s.inode('New 2.pdf'), libraryFiles: single!.libraryFiles!.map((file) => ({ ...file, ino: s.inode('New 2.pdf') })) })
    await s.setRow(third!.id, { ino: s.inode('New 3') })
    expect(await s.text('New 1/book.pdf', 'New 2.pdf', 'New 3/book.pdf')).toBe('3 added')
    expect((await s.rowAt('Folder')).id).toBe(folder!.id)
  })

  test.each(['book', 'podcast'] as const)('%s: files moved to a new folder keep their item by all their audio files (#5379)', async (mediaType) => {
    const s = await batchSetup(mediaType)
    s.putMedia('Old/01.mp3')
    s.putMedia('Old/02.mp3')
    await s.scan()
    const { id } = await s.rowAt('Old')
    s.moveFiles('Old', 'Author/New')
    expect(await s.text('Author/New/01.mp3', 'Author/New/02.mp3')).toBe('1 updated')
    expect((await s.rows()).map((row) => [row.id, row.relPath])).toEqual([[id, 'Author/New']])
  })

  test('not when a file was added, the old folder is still there, or two items fit', async () => {
    for (const change of ['added', 'kept', 'twice']) {
      const s = await batchSetup()
      s.putMedia('Old/01.mp3')
      s.putMedia('Old/02.mp3')
      s.putMedia('Other/01.mp3')
      await s.scan()
      const { libraryFiles } = await s.rowAt('Old')
      mkdirSync(join(s.dir, 'New')) // before `Old` is deleted: ext4 would give it the free inode number
      s.moveFiles('Old', 'New')
      if (change === 'added') s.putMedia('New/03.mp3')
      if (change === 'kept') mkdirSync(join(s.dir, 'Old'))
      if (change === 'twice') {
        s.move('Other', '.away')
        await s.setRow((await s.rowAt('Other')).id, { libraryFiles })
      }
      expect([change, await s.text('New/01.mp3')]).toEqual([change, '1 added'])
    }
  })
})

/** The same change, seen by a batch or by a library scan, ends the same way. */
describe.each(['batch', 'library scan'])('an item that is still at its path, %s', (by) => {
  const see = (s: Awaited<ReturnType<typeof batchSetup>>, ...paths: string[]) => (by === 'batch' ? s.batch(...paths) : s.scan())
  const result = async (s: Awaited<ReturnType<typeof batchSetup>>) => (await s.rows()).map((row) => [row.id, row.relPath, row.isMissing, row.libraryFiles!.map((file) => file.metadata.relPath)])

  test('a file moved out of a book folder is a new item, the book keeps its item and loses the file', async () => {
    const s = await batchSetup()
    s.putMedia('Book/01.mp3')
    s.putMedia('Book/02.mp3')
    await s.scan()
    const { id } = await s.rowAt('Book')
    s.move('Book/02.mp3', '02.mp3')
    await see(s, '02.mp3') // the watcher reports only the new path of a rename
    expect(await result(s)).toEqual([[expect.any(String), '02.mp3', false, ['02.mp3']], [id, 'Book', false, ['01.mp3']]])
    expect((await s.book('Book')).audioFiles).toHaveLength(1)
  })

  test('a hard link of a single file or of a file of a book is a new item', async () => {
    const s = await batchSetup()
    s.putMedia('Loose.mp3')
    s.putMedia('Book/01.mp3')
    await s.scan()
    const [book, loose] = await s.rows()
    mkdirSync(join(s.dir, 'Loose'))
    linkSync(join(s.dir, 'Loose.mp3'), join(s.dir, 'Loose/Loose.mp3'))
    linkSync(join(s.dir, 'Book/01.mp3'), join(s.dir, '01.mp3'))
    await see(s, 'Loose/Loose.mp3', '01.mp3')
    const rows = await s.rows()
    expect(rows.map((row) => row.relPath)).toEqual(['01.mp3', 'Book', 'Loose', 'Loose.mp3'])
    expect([rows[1]!.id, rows[3]!.id]).toEqual([book!.id, loose!.id])
  })

  test.each(['book', 'podcast'] as const)('%s: a renamed folder whose old path has other media by now is a new item', async (mediaType) => {
    const s = await batchSetup(mediaType)
    s.putMedia('Item/old.mp3')
    await s.scan()
    const { id } = await s.rowAt('Item')
    s.move('Item', 'Renamed')
    s.putMedia('Item/other.m4b', 'tiny-chapters.m4b')
    await see(s, 'Renamed/old.mp3', 'Item/other.m4b')
    expect(await result(s)).toEqual([[id, 'Item', false, ['other.m4b']], [expect.any(String), 'Renamed', false, ['old.mp3']]])
  })

  test.each(['book', 'podcast'] as const)('%s: a renamed folder that is there again with only a cover keeps its item', async (mediaType) => {
    const s = await batchSetup(mediaType)
    s.putMedia('Old/01.mp3')
    await s.scan()
    const { id } = await s.rowAt('Old')
    s.move('Old', 'New')
    s.put('Old/cover.jpg', 'x')
    await see(s, 'New/01.mp3')
    expect(await result(s)).toEqual([[id, 'New', false, ['01.mp3']]])
  })

  test('a file that leaves its folder keeps its item when only a cover stays', async () => {
    const s = await batchSetup()
    s.putMedia('Book/Book.mp3')
    s.put('Book/cover.jpg', 'x')
    await s.scan()
    const { id } = await s.rowAt('Book')
    s.move('Book/Book.mp3', 'Book.mp3')
    await see(s, 'Book.mp3')
    expect((await s.rows()).map((row) => [row.id, row.relPath, row.isFile])).toEqual([[id, 'Book.mp3', true]])
  })

  test('a cover beside several changed and new books: each of them is scanned', async () => {
    const s = await batchSetup()
    for (const name of ['A', 'B', 'Series/C']) s.put(`Author/${name}/book.pdf`, 'x')
    await s.scan()
    s.put('Author/cover.jpg', 'x')
    s.put('Author/Series/cover.jpg', 'x')
    for (const name of ['A', 'B', 'Series/C']) s.put(`Author/${name}/book.pdf`, 'other')
    const added = ['N1', 'N2', 'New Series/N3', 'New Series/N4', 'N5/CD 1'].map((name) => `Author/${name}`)
    for (const path of added) s.put(`${path}/book.pdf`, 'x')
    s.calls.length = 0
    await see(s, 'Author/cover.jpg', 'Author/Series/cover.jpg', ...['A', 'B', 'Series/C'].map((name) => `Author/${name}/book.pdf`), ...added.map((path) => `${path}/book.pdf`))
    expect(s.finished()[0]!.toJSON().data.scanResults).toMatchObject({ added: 5, updated: 3 })
    expect(await s.items()).toEqual(['A', 'B', 'N1', 'N2', 'N5', 'New Series/N3', 'New Series/N4', 'Series/C'].map((name) => `Author/${name}`))
  })

  test.each([true, false])('a new book whose deeper file is reported first is one item, with a cover beside it: %p', async (withCover) => {
    const s = await batchSetup()
    s.put('Author/A/book.pdf', 'x')
    await s.scan()
    s.putMedia('Author/N/Extra/02.mp3')
    s.putMedia('Author/N/01.mp3')
    if (withCover) s.put('Author/cover.jpg', 'x')
    await see(s, ...(withCover ? ['Author/cover.jpg'] : []), 'Author/N/Extra/02.mp3', 'Author/N/01.mp3')
    expect(await s.items()).toEqual(['Author/A', 'Author/N'])
    expect((await s.book('Author/N')).audioFiles).toHaveLength(2)
  })

  // An object lists keys that are whole numbers, such as 1984, before all others.
  test.each([['Author', 'first'], ['Author', 'last'], ['1984', 'first'], ['1984', 'last']])('new books of a new author are items of their own: %s, the cover beside them reported %s', async (author, order) => {
    const s = await batchSetup()
    const names = [`${author}/N1/book.pdf`, `${author}/N2/book.pdf`]
    const cover = `${author}/cover.jpg`
    for (const path of [...names, cover]) s.put(path, 'x')
    await see(s, ...(order === 'first' ? [cover, ...names] : [...names, cover]))
    expect(await s.items()).toEqual([`${author}/N1`, `${author}/N2`])
  })
})

describe('batches and the task', () => {
  test('two batches sent together run one after the other', async () => {
    const s = await batchSetup()
    s.put('B/book.pdf', 'x')
    s.put('A/book.pdf', 'x')
    const hold = s.holdNewBook()
    try {
      const both = [s.batch('B/book.pdf'), s.batch('A/book.pdf')]
      await hold.reached
      await Bun.sleep(50)
      expect(s.events()).toEqual([])
      hold.release()
      await Promise.all(both)
      expect(s.events()).toEqual(['item_added B', 'item_added A'])
      expect(s.finished()).toHaveLength(2)
    } finally {
      hold.restore()
    }
  })

  test('an item that fails is logged and skipped, known or new', async () => {
    const s = await batchSetup()
    s.put('Known/book.pdf', 'x')
    await s.scan()
    s.put('Known/book.pdf', 'other')
    for (const name of ['A', 'B']) s.put(`${name}/book.pdf`, 'x')
    const { prototype } = s.sc.books.constructor
    const spies = [spyOn(prototype, 'rescanExistingBookLibraryItem').mockRejectedValueOnce(new Error('broken')), spyOn(prototype, 'scanNewBookLibraryItem').mockRejectedValueOnce(new Error('broken'))]
    try {
      const task = await s.batch('Known/book.pdf', 'A/book.pdf', 'B/book.pdf')
      expect(task).toMatchObject({ isFinished: true, isFailed: false, data: { scanResults: { text: '1 added' } } })
      for (const name of ['Known', 'A']) expect(logs.error).toHaveBeenCalledWith(logPrefix('ERROR'), `[LibraryScanner] Failed to scan "${join(s.dir, name)}" - skipping it`, expect.any(Error))
      expect(await s.text('Known/book.pdf', 'A/book.pdf')).toBe('1 added, 1 updated')
    } finally {
      for (const spy of spies) spy.mockRestore()
    }
  })

  test('a batch that fails ends its task as failed, does not reject, and the next one runs', async () => {
    const s = await batchSetup()
    s.put('A/book.pdf', 'x')
    spyOn(s.deps.libraries, 'findByIdWithFolders').mockRejectedValueOnce(new Error('broken'))
    expect(await s.batch('A/book.pdf')).toMatchObject(FAILED)
    expect(s.finished()).toHaveLength(1)
    expect(await s.text('A/book.pdf')).toBe('1 added')
  })

  test('an unknown library is logged, the task finishes; an empty batch finishes too', async () => {
    const s = await batchSetup()
    const task = s.newTask()
    await s.service.scanFilesChanged([{ ...s.updates('A/book.pdf')[0]!, libraryId: 'nope' }], task)
    expect(logs.error).toHaveBeenLastCalledWith(logPrefix('ERROR'), '[LibraryScanner] Library "nope" not found in files changed nope')
    expect(task.toJSON()).toMatchObject({ isFinished: true, isFailed: false })
    expect(await s.text()).toBe('No changes needed')
    expect(s.finished()).toHaveLength(2)
  })
})

describe('batches and library scans', () => {
  test.each(['completed', 'canceled', 'failed'])('a batch waits for the scan of its library, %s; the item is added once; another library does not wait', async (end) => {
    const s = await batchSetup()
    const second = await s.secondLibrary()
    s.put('A/book.pdf', 'x')
    s.put('B/book.pdf', 'x')
    await Bun.write(join(second.dir, 'C/book.pdf'), 'x')
    const hold = s.holdNewBook()
    try {
      const scan = s.scan()
      await hold.reached
      if (end === 'canceled') s.service.setCancelLibraryScan(s.libraryId)
      // Fails when the scan saves the library, after its items.
      if (end === 'failed') s.deps.sqlite.run(`CREATE TRIGGER no_scan BEFORE UPDATE ON libraries BEGIN SELECT RAISE(ABORT, 'broken'); END`)

      const task = s.newTask()
      const waiting = s.service.scanFilesChanged([...s.updates('A/book.pdf', 'B/book.pdf'), second.update('C/book.pdf')], task)
      const other = s.newTask()
      await s.service.scanFilesChanged([second.update('C/book.pdf')], other)
      expect(s.events()).toEqual(['item_added C'])
      expect([task.toJSON().isFinished, other.toJSON().isFinished]).toEqual([false, true])

      hold.release()
      await Promise.all([scan, waiting])
      expect(await s.items()).toEqual(['A', 'B'])
      expect(task.toJSON()).toMatchObject({ isFinished: true, isFailed: false, data: { scanResults: { added: end === 'canceled' ? 2 : 1 } } })
      expect(s.finished().find((t) => t.action === 'library-scan')!.toJSON().isFailed).toBe(end === 'failed')
    } finally {
      hold.restore()
    }
  })

  test('a library scan that starts while a batch adds an item does not add it again', async () => {
    const s = await batchSetup()
    s.put('A/book.pdf', 'x')
    const hold = s.holdNewBook()
    try {
      const batch = s.batch('A/book.pdf')
      await hold.reached
      const scan = s.scan()
      await Bun.sleep(100)
      expect(s.service.isScanning(s.libraryId)).toBe(true)
      hold.release()
      await Promise.all([batch, scan])
      expect(await s.items()).toEqual(['A'])
    } finally {
      hold.restore()
    }
  })

  test('a match-all does not hold a batch back', async () => {
    const s = await batchSetup()
    s.put('A/book.pdf', 'x')
    s.service.addScanning(s.libraryId)
    expect(await s.text('A/book.pdf')).toBe('1 added')
  })

  test('stop ends the tasks of the running and the waiting batch, waits for the item being added, and scans no further one', async () => {
    const s = await batchSetup()
    for (const name of ['A', 'B', 'C']) s.put(`${name}/book.pdf`, 'x')
    const hold = s.holdNewBook()
    try {
      const batches = [s.batch('A/book.pdf', 'B/book.pdf'), s.batch('C/book.pdf')]
      await hold.reached
      let ended = false
      const stopped = s.service.stop().then(() => (ended = true))
      for (const task of await Promise.all(batches)) expect(task).toMatchObject(FAILED)
      await Bun.sleep(50)
      expect(ended).toBe(false)
      hold.release()
      await stopped
      expect(await s.items()).toEqual(['A'])
      expect(await s.batch('B/book.pdf')).toMatchObject(FAILED)
      expect(await s.items()).toEqual(['A'])
      expect(s.finished()).toHaveLength(3)
    } finally {
      hold.restore()
    }
  })
})
