import { describe, expect, setDefaultTimeout, spyOn, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import * as fsPromises from 'node:fs/promises'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import type { AudioFileObject, LibraryFileObject } from '../../src/db/json-types'
import { authors, bookAuthors, books, bookSeries, libraryItems, series } from '../../src/db/schema'
import { updateAudioFileFromScan } from '../../src/scanner/book-scanner'
import { saveEbookCoverArt, saveEmbeddedCoverArt } from '../../src/scanner/covers'
import { LibraryItemScanData } from '../../src/scanner/library-item-scan-data'
import type { BookExpanded } from '../../src/services/library-items'
import { logs, useTempDir } from '../auth/helpers'
import { zip } from '../fixtures/scanner/build-ebooks'
import { buildBooks, changeBooks, ScanReader, taggedMp3 } from '../fixtures/scanner/scan-library'
import oracle from '../fixtures/scanner/legacy-scan-books.json'
import { MEDIA, RecordingLog, renameAll, RENAMES, root, setup, useScanRoot } from './scan-setup'

setDefaultTimeout(30_000) // starts the real ffmpeg and ffprobe
useTempDir()
useScanRoot()

const metadata = (values: object) => JSON.stringify({ title: 'Book', authors: ['Ann'], series: ['Saga #1'], ...values })

describe('oracle: rows, metadata.json files and events as legacy', () => {
  test('a first scan, then changed files', async () => {
    const s = await setup()
    await buildBooks(s.dir)
    const reader = new ScanReader(s.deps.sqlite, s.libraryId, s.deps.config.metadataPath, s.dir)
    const added = new RecordingLog()
    const ignored: string[] = []
    for (const data of await s.found()) if (!(await s.sc.books.scanNewBookLibraryItem(data, s.settings, added))) ignored.push(data.relPath)
    await s.finish(added)
    expect(ignored).toEqual(['Zed/Broken'])
    expect(added.lines).toContain('Library item at path "Zed/Broken" has no audio files and no ebook file - ignoring')
    expect(reader.read()).toEqual(oracle.added.rows as never)
    expect(reader.events(s.events())).toEqual(oracle.added.events as never)

    s.calls.length = 0
    changeBooks(s.dir)
    const updated = new RecordingLog()
    for (const existing of await s.deps.db.select().from(libraryItems).where(eq(libraryItems.libraryId, s.libraryId))) {
      const data = (await s.found()).find((item) => item.path === existing.path)!
      await data.checkLibraryItemData(existing, updated)
      if (!data.hasLibraryFileChanges) continue
      const { wasUpdated } = await s.sc.books.rescanExistingBookLibraryItem(existing, data, s.settings, updated)
      // As legacy: a second ebook changes the item's files, not the book.
      expect([existing.relPath, wasUpdated]).toEqual([existing.relPath, existing.relPath !== 'Author Three/Ebook Only'])
    }
    await s.finish(updated)
    expect(reader.read()).toEqual(oracle.updated.rows as never)
    expect(reader.events(s.events())).toEqual(oracle.updated.events as never)
  })
})

describe('scanNewBookLibraryItem', () => {
  test('answers the saved item with its authors and series', async () => {
    const s = await setup()
    s.putMedia('Book/01.mp3')
    s.put('Book/metadata.json', metadata({}))
    const item = (await s.add('Book'))!
    expect(item).toEqual((await s.deps.libraryItems.getExpandedById(item.id))!)
    expect(item.media).toMatchObject({ title: 'Book', authors: [{ name: 'Ann' }], series: [{ name: 'Saga', bookSeries: { sequence: '1' } }] })
  })

  test('fills the filter data', async () => {
    const s = await setup()
    s.putMedia('Book/01.mp3')
    s.put('Book/metadata.json', metadata({ narrators: ['Reader'], genres: ['G'], tags: ['T'], publisher: 'P', language: 'en', publishedYear: '1987' }))
    await s.add('Book')
    expect(s.deps.filterData.get(s.libraryId)).toMatchObject({ authors: [{ name: 'Ann' }], series: [{ name: 'Saga' }], narrators: ['Reader'], genres: ['G'], tags: ['T'], publishers: ['P'], languages: ['en'], publishedDecades: ['1980'] })
  })

  // Upstream #5250 (porting/scanner.md).
  test.each([
    ['the saved metadata.json wins by default', undefined, false],
    ['the tags win when they come last', ['folderStructure', 'absMetadata', 'audioMetatags'], true]
  ])('explicit and abridged tags: a new book has them; on a file changed later, %s', async (_name, metadataPrecedence, expected) => {
    const s = await setup({}, metadataPrecedence && { metadataPrecedence })
    const tagged = join(mkdtempSync(join(root, 'tagged-')), 'a.mp3')
    expect((await s.deps.media.ffmpeg(['-i', join(MEDIA, 'tiny.mp3'), '-metadata', 'ITUNESADVISORY=1', '-metadata', 'ABRIDGED=yes', tagged])).code).toBe(0)
    const bytes = readFileSync(tagged)
    s.put('New/01.mp3', bytes)
    await s.add('New')
    expect(await s.book('New')).toMatchObject({ explicit: true, abridged: true })

    s.putMedia('Old/01.mp3')
    await s.add('Old')
    expect(await s.book('Old')).toMatchObject({ explicit: false, abridged: false })
    s.put('Old/01.mp3', bytes)
    await s.rescan('Old')
    expect(await s.book('Old')).toMatchObject({ explicit: expected, abridged: expected, audioFiles: [{ metaTags: { tagItunesAdvisory: '1', tagAbridged: 'yes' } }] })
  })

  test('audiobooksOnly: an ebook alone is ignored, next to audio it is supplementary', async () => {
    const s = await setup({}, { audiobooksOnly: true })
    s.putMedia('Both/01.mp3')
    s.put('Both/book.epub', 'x')
    const item = (await s.add('Both'))!
    expect((item.media as BookExpanded).ebookFile).toBeNull()
    expect(item.libraryFiles!.find((lf) => lf.metadata.ext === '.epub')!.isSupplementary).toBe(true)
  })

  test.each(['constructor', '__proto__', 'toString'])('an author, series, narrator, genre and tag named %s', async (name) => {
    const s = await setup()
    s.putMedia('Book/01.mp3')
    s.put('Book/metadata.json', metadata({ authors: [name], series: [name], narrators: [name], genres: [name], tags: [name] }))
    await s.add('Book')
    expect(await s.book('Book')).toMatchObject({ authors: [{ name }], series: [{ name }], narrators: [name], genres: [name], tags: [name] })
    s.put('Book/metadata.json', metadata({ authors: [name, 'Ann'], series: ['Saga'] }))
    const log = new RecordingLog()
    await s.rescan('Book', log)
    await s.finish(log)
    expect(await s.book('Book')).toMatchObject({ authors: [{ name }, { name: 'Ann' }], series: [{ name: 'Saga' }] })
  })
})

describe('rescanExistingBookLibraryItem', () => {
  test('a removed audio file leaves the book; the chapters are as in legacy', async () => {
    const s = await setup()
    await buildBooks(s.dir)
    const path = 'Author One/Series A/Book 1'
    await s.add(path)
    expect((await s.book(path)).chapters).toHaveLength(2)
    rmSync(join(s.dir, path, '02.mp3'))
    const { wasUpdated, libraryItem } = await s.rescan(path)
    expect(wasUpdated).toBe(true)
    const book = libraryItem.media as BookExpanded
    expect(book.audioFiles!.map((af) => af.metadata.filename)).toEqual(['01.mp3'])
    // As legacy: one file without chapters gives none, so those in the stored metadata.json stay.
    expect(book.chapters!.map((chapter) => chapter.title)).toEqual(oracle.updated.rows.items.find(({ item }) => item.relPath === path)!.book.chapters.map((chapter) => chapter.title))
  })

  test('nothing changed: no write, wasUpdated false', async () => {
    const s = await setup()
    s.putMedia('Book/01.mp3')
    await s.add('Book')
    const before = s.dump()
    expect((await s.rescan('Book')).wasUpdated).toBe(false)
    expect(s.dump()).toEqual(before)
  })

  test('saves what checkLibraryItemData changed on the row, without the title it holds', async () => {
    const s = await setup()
    s.putMedia('Book/01.mp3')
    s.put('Book/metadata.json', metadata({}))
    await s.add('Book')
    s.put('Book/notes.txt', 'new file')
    s.put('Book/metadata.json', metadata({ title: 'The New Title' }))
    const { libraryItem } = await s.rescan('Book')
    const row = await s.rowAt('Book')
    expect(row.libraryFiles!.map((lf) => lf.metadata.filename)).toEqual(['01.mp3', 'metadata.json', 'notes.txt'])
    // Set by the database's triggers.
    expect(row).toMatchObject({ title: 'The New Title', titleIgnorePrefix: 'New Title' })
    expect(libraryItem).toMatchObject({ title: 'The New Title', titleIgnorePrefix: 'New Title' })
    expect(row.updatedAt.valueOf()).toBeGreaterThan(row.createdAt.valueOf())
  })

  test('an audio file replaced by rename (new inode, same path) is updated; the item, its id and what was set by hand stay', async () => {
    const s = await setup()
    s.putMedia('Book/01.mp3')
    const item = (await s.add('Book'))!
    const book = item.media as BookExpanded
    const [before] = book.audioFiles!
    await s.deps.db.update(books).set({ audioFiles: [{ ...before!, manuallyVerified: true, addedAt: 5 }] }).where(eq(books.id, book.id))
    s.putMedia('Book/new.tmp', 'tiny-chapters.m4b')
    renameSync(join(s.dir, 'Book/new.tmp'), join(s.dir, 'Book/01.mp3'))

    const { libraryItem, wasUpdated } = await s.rescan('Book')
    expect(wasUpdated).toBe(true)
    expect([libraryItem.id, libraryItem.mediaId]).toEqual([item.id, item.mediaId])
    const ino = String(statSync(join(s.dir, 'Book/01.mp3'), { bigint: true }).ino)
    expect(ino).not.toBe(before!.ino)
    expect(libraryItem.libraryFiles!.map((lf) => lf.ino)).toEqual([ino])
    const after = (libraryItem.media as BookExpanded).audioFiles!
    expect(after).toHaveLength(1)
    expect(after[0]).toMatchObject({ ino, codec: 'aac', index: 1, manuallyVerified: true, addedAt: 5, chapters: [{ title: 'Chapter 1' }, { title: 'Chapter 2' }] })
    expect((await s.deps.db.select().from(libraryItems).where(eq(libraryItems.libraryId, s.libraryId))).length).toBe(1)
  })

  test('all media gone: missing; back again: not missing', async () => {
    const s = await setup()
    s.putMedia('Book/01.mp3')
    s.put('Book/book.epub', 'x')
    await s.add('Book')
    const existing = await s.rowAt('Book')
    const [data] = await s.found()
    const empty = new LibraryItemScanData({ ...data!, libraryFiles: [] })
    const log = new RecordingLog()
    await empty.checkLibraryItemData(existing, log)
    await s.sc.books.rescanExistingBookLibraryItem(existing, empty, s.settings, log)
    expect(await s.rowAt('Book')).toMatchObject({ isMissing: true, libraryFiles: [] })
    expect(log.lines).toContain('Book "Tiny" has no audio files and no ebook file. Setting library item as missing')
    await s.rescan('Book')
    expect(await s.rowAt('Book')).toMatchObject({ isMissing: false, libraryFiles: [{}, {}] })
    expect((await s.book('Book')).audioFiles).toHaveLength(1)
  })

  test('cover: a removed one is dropped, a renamed one followed, and an image is picked when there is none', async () => {
    const s = await setup()
    s.putMedia('Book/01.mp3')
    s.put('Book/art.jpg', 'image')
    await s.add('Book')
    expect((await s.book('Book')).coverPath).toBe(join(s.dir, 'Book/art.jpg'))
    renameSync(join(s.dir, 'Book/art.jpg'), join(s.dir, 'Book/other.jpg'))
    await s.rescan('Book')
    expect((await s.book('Book')).coverPath).toBe(join(s.dir, 'Book/other.jpg'))
    rmSync(join(s.dir, 'Book/other.jpg'))
    await s.rescan('Book')
    expect((await s.book('Book')).coverPath).toBeNull()
    s.put('Book/a.jpg', 'image')
    s.put('Book/cover.jpg', 'image')
    await s.rescan('Book')
    expect((await s.book('Book')).coverPath).toBe(join(s.dir, 'Book/cover.jpg'))
  })

  test('text from files is cut in the scan log', async () => {
    const s = await setup()
    s.putMedia('Book/01.mp3')
    await s.add('Book')
    const long = 'x'.repeat(1_000_000)
    s.put('Book/metadata.json', metadata({ title: long, description: long, authors: [long], series: [long], genres: [long], tags: [long], narrators: [long] }))
    const log = new RecordingLog()
    expect((await s.rescan('Book', log)).wasUpdated).toBe(true)
    expect((await s.book('Book')).description).toHaveLength(1_000_000)
    s.put('Book/metadata.json', metadata({ title: long, authors: ['Ann'], series: ['Saga'] }))
    await s.rescan('Book', log)
    expect(Math.max(...log.lines.map((line) => line.length))).toBeLessThanOrEqual(10_000)
  })
})

// legacy/test/server/scanner/BookScanner.test.js: rows that exist in the database but that this scan's loaded book does not show.
describe('BookScanner.rescanExistingBookLibraryItem (ported from legacy)', () => {
  async function stale(values: object) {
    const s = await setup()
    s.putMedia('Book/01.mp3')
    s.put('Book/metadata.json', JSON.stringify({ title: 'Test Book', authors: [], series: [] }))
    const item = (await s.add('Book'))!
    const book = item.media as BookExpanded
    await s.deps.db.delete(bookAuthors).where(eq(bookAuthors.bookId, book.id))
    s.put('Book/metadata.json', JSON.stringify({ title: 'Test Book', ...values }))
    spyOn(s.deps.libraryItems, 'getExpandedById').mockResolvedValueOnce({ ...item, media: { ...book, authors: [], series: [] } })
    const now = new Date()
    const addSeries = async () => {
      const id = crypto.randomUUID()
      await s.deps.db.insert(series).values({ id, name: 'Crescent City', libraryId: s.libraryId, createdAt: now, updatedAt: now })
      return id
    }
    return { ...s, bookId: book.id, now, addSeries }
  }

  test('does not throw when the bookSeries link already exists', async () => {
    const s = await stale({ series: ['Crescent City #3'] })
    const seriesId = await s.addSeries()
    s.deps.filterData.addSeriesToFilterData(s.libraryId, 'Crescent City', seriesId)
    await s.deps.db.insert(bookSeries).values({ id: crypto.randomUUID(), bookId: s.bookId, seriesId, sequence: '3', createdAt: s.now })
    expect((await s.rescan('Book')).wasUpdated).toBe(true)
    expect(await s.deps.db.select().from(bookSeries).where(eq(bookSeries.bookId, s.bookId))).toHaveLength(1)
  })

  test('reuses an existing series when create hits the name unique constraint', async () => {
    const s = await stale({ series: ['Crescent City #3'] })
    const seriesId = await s.addSeries() // not in the filter data
    await s.rescan('Book')
    expect(await s.deps.db.select().from(series).where(eq(series.libraryId, s.libraryId))).toHaveLength(1)
    expect(await s.deps.db.select().from(bookSeries).where(eq(bookSeries.bookId, s.bookId))).toMatchObject([{ seriesId, sequence: '3' }])
  })

  test('does not throw when the bookAuthor link already exists', async () => {
    const s = await stale({ authors: ['Sarah Maas'] })
    const authorId = crypto.randomUUID()
    await s.deps.db.insert(authors).values({ id: authorId, name: 'Sarah Maas', libraryId: s.libraryId, createdAt: s.now, updatedAt: s.now })
    s.deps.filterData.addAuthorToFilterData(s.libraryId, 'Sarah Maas', authorId)
    await s.deps.db.insert(bookAuthors).values({ id: crypto.randomUUID(), bookId: s.bookId, authorId, createdAt: s.now })
    await s.rescan('Book')
    expect(await s.deps.db.select().from(bookAuthors).where(eq(bookAuthors.bookId, s.bookId))).toMatchObject([{ authorId }])
  })
})

describe('a failure inside one item', () => {
  // A trigger fails the statement that would run first or last: nothing of the item may stay.
  const failOn = (s: Awaited<ReturnType<typeof setup>>, when: string) => s.deps.sqlite.run(`CREATE TEMP TRIGGER fail ${when} BEGIN SELECT RAISE(ABORT, 'disk full'); END`)
  const heal = (s: Awaited<ReturnType<typeof setup>>) => s.deps.sqlite.run('DROP TRIGGER fail')

  test.each([
    ['before the first write', 'BEFORE INSERT ON books'],
    ['before the last write', 'BEFORE INSERT ON libraryItems'],
    ['after the last write', 'AFTER INSERT ON libraryItems']
  ])('new item, %s: rejects, no rows, events or counts, and the next scan adds it', async (_name, when) => {
    const s = await setup()
    s.putMedia('Book/01.m4b', 'tiny-chapters.m4b')
    s.put('Book/metadata.json', metadata({}))
    const before = s.dump()
    const filterData = structuredClone(s.deps.filterData.get(s.libraryId))
    failOn(s, when)
    const log = new RecordingLog()
    await expect(s.add('Book', log)).rejects.toThrow('disk full')
    expect(s.dump()).toEqual(before)
    expect(s.events()).toEqual([])
    expect(s.deps.filterData.get(s.libraryId)).toEqual(filterData)
    expect(log.authorsNumBooksChangedIds.size).toBe(0)
    const itemsDir = join(s.deps.config.metadataPath, 'items')
    expect(existsSync(itemsDir) ? readdirSync(itemsDir) : []).toEqual([])
    heal(s)
    const item = (await s.add('Book'))!
    expect(existsSync(item.media.coverPath!)).toBe(true)
    expect(s.events().map((e) => e.event)).toEqual(['author_added'])
  })

  test.each([
    ['before the first write', 'BEFORE UPDATE ON books'],
    ['before the last write', 'BEFORE UPDATE OF libraryFiles ON libraryItems'],
    ['after the last write', 'AFTER UPDATE OF libraryFiles ON libraryItems']
  ])('existing item, %s: rejects, the rows are as before, and the next scan applies everything', async (_name, when) => {
    const s = await setup()
    s.putMedia('Book/01.mp3')
    s.put('Book/metadata.json', metadata({}))
    const { id } = (await s.add('Book'))!
    s.putMedia('Book/01.mp3', 'tiny-chapters.m4b') // has a cover
    s.put('Book/metadata.json', metadata({ title: 'Changed', authors: ['Bob'], series: ['Other #2'] }))
    s.calls.length = 0
    const before = s.dump()
    const filterData = structuredClone(s.deps.filterData.get(s.libraryId))
    failOn(s, when)
    const log = new RecordingLog()
    await expect(s.rescan('Book', log)).rejects.toThrow('disk full')
    expect(s.dump()).toEqual(before)
    expect(s.events()).toEqual([])
    expect(s.deps.filterData.get(s.libraryId)).toEqual(filterData)
    expect([log.authorsNumBooksChangedIds.size, log.authorsRemovedFromBooks, log.seriesRemovedFromBooks]).toEqual([0, [], []])
    // A cover left here would keep the next scan from extracting it.
    expect(readdirSync(s.metadataDir(id))).toEqual(['metadata.json'])

    heal(s)
    const { wasUpdated } = await s.rescan('Book')
    expect(wasUpdated).toBe(true)
    expect(await s.book('Book')).toMatchObject({ title: 'Changed', authors: [{ name: 'Bob' }], series: [{ name: 'Other' }], coverPath: join(s.metadataDir(id), 'cover.png') })
    expect(s.events().map((e) => e.event)).toEqual(['author_added'])
  })
})

describe('the cover cache cannot be purged', () => {
  async function withNewCover() {
    const s = await setup()
    s.putMedia('Book/01.mp3')
    const { id } = (await s.add('Book'))!
    s.putMedia('Book/01.mp3', 'tiny-chapters.m4b')
    return { ...s, id }
  }

  test('its folder is missing: nothing to purge, the cover is saved', async () => {
    const s = await withNewCover()
    rmSync(join(s.deps.config.metadataPath, 'cache'), { recursive: true, force: true })
    logs.error.mockClear()
    logs.warn.mockClear()
    const { libraryItem } = await s.rescan('Book')
    expect(libraryItem.media.coverPath).toBe(join(s.metadataDir(s.id), 'cover.png'))
    expect(existsSync(libraryItem.media.coverPath!)).toBe(true)
    expect([logs.error.mock.calls, logs.warn.mock.calls]).toEqual([[], []])
  })

  test('another error: the scan rejects without leaving the cover, and the next scan saves it', async () => {
    const s = await withNewCover()
    const purge = spyOn(s.deps.areas.items.cache, 'purgeCoverCache').mockRejectedValueOnce(Object.assign(new Error('EACCES: no access'), { code: 'EACCES' }))
    await expect(s.rescan('Book')).rejects.toThrow('EACCES')
    expect(purge).toHaveBeenCalledTimes(1)
    expect(readdirSync(s.metadataDir(s.id))).toEqual(['metadata.json'])
    expect((await s.rescan('Book')).libraryItem.media.coverPath).toBe(join(s.metadataDir(s.id), 'cover.png'))
  })

  test('another error on a new item with storeCoverWithItem: no cover stays in its folder', async () => {
    const s = await setup({ storeCoverWithItem: true })
    s.putMedia('Book/01.m4b', 'tiny-chapters.m4b')
    spyOn(s.deps.areas.items.cache, 'purgeCoverCache').mockRejectedValueOnce(new Error('no access'))
    await expect(s.add('Book')).rejects.toThrow('no access')
    expect(readdirSync(join(s.dir, 'Book'))).toEqual(['01.m4b'])
  })
})

test('an error after the commit keeps the files of the saved item', async () => {
  const s = await setup()
  s.putMedia('Book/01.m4b', 'tiny-chapters.m4b')
  const emitter = spyOn(s.deps.ports.realtime, 'emitter').mockImplementation(() => {
    throw new Error('emit failed')
  })
  await expect(s.add('Book')).rejects.toThrow('emit failed')
  emitter.mockRestore()
  const row = await s.rowAt('Book')
  expect(readdirSync(s.metadataDir(row.id)).sort()).toEqual(['cover.png', 'metadata.json'])
})

// The lookup ignores case then, as legacy.
describe('filter data not loaded', () => {
  const saved = async (s: Awaited<ReturnType<typeof setup>>, path: string) => {
    const { authors, series } = JSON.parse(readFileSync(join(s.metadataDir((await s.rowAt(path)).id), 'metadata.json'), 'utf8'))
    return { authors, series }
  }

  test('a new book: names in another case are the stored author and series, once', async () => {
    const s = await setup()
    s.putMedia('A/01.mp3')
    s.put('A/metadata.json', metadata({}))
    await s.add('A')
    s.deps.filterData.removeLibrary(s.libraryId)
    s.putMedia('B/01.mp3')
    s.put('B/metadata.json', metadata({ authors: ['ann', 'ANN'], series: ['SAGA #2', 'saga #3'] }))
    await s.add('B')
    expect(await s.book('B')).toMatchObject({ authors: [{ name: 'Ann' }], series: [{ name: 'Saga', bookSeries: { sequence: '2' } }] })
    expect(await saved(s, 'B')).toEqual({ authors: ['Ann'], series: ['Saga #2'] })
    expect(await s.rowAt('B')).toMatchObject({ authorNamesFirstLast: 'Ann', authorNamesLastFirst: 'Ann' })
  })

  test('a rescan: a name in another case keeps the author and series on the book, and updates the sequence', async () => {
    const s = await setup()
    s.putMedia('A/01.mp3')
    s.put('A/metadata.json', metadata({}))
    await s.add('A')
    const before = await s.book('A')
    s.deps.filterData.removeLibrary(s.libraryId)
    s.calls.length = 0
    s.put('A/metadata.json', metadata({ title: 'Other', authors: ['ann', 'Bob'], series: ['saga #2', 'More'] }))
    const log = new RecordingLog()
    await s.rescan('A', log)
    await s.finish(log)
    const after = await s.book('A')
    expect(after).toMatchObject({ title: 'Other', authors: [{ name: 'Ann' }, { name: 'Bob' }], series: [{ name: 'Saga', bookSeries: { sequence: '2' } }, { name: 'More' }] })
    expect([after.authors[0]!.id, after.series[0]!.id]).toEqual([before.authors[0]!.id, before.series[0]!.id])
    expect(await saved(s, 'A')).toEqual({ authors: ['Ann', 'Bob'], series: ['Saga #2', 'More'] })
    expect(s.events().map((e) => e.event)).toEqual(['author_added'])
  })

  test('a rescan: only the case differs, so nothing is updated', async () => {
    const s = await setup()
    s.putMedia('A/01.mp3')
    s.put('A/metadata.json', metadata({}))
    await s.add('A')
    s.deps.filterData.removeLibrary(s.libraryId)
    // The exact name wins over a second spelling, on every scan.
    s.put('A/metadata.json', metadata({ authors: ['ANN', 'Ann'], series: ['SAGA #7', 'Saga #1'] }))
    const log = new RecordingLog()
    expect((await s.rescan('A', log)).wasUpdated).toBe(false)
    expect(await s.book('A')).toMatchObject({ authors: [{ name: 'Ann' }], series: [{ name: 'Saga', bookSeries: { sequence: '1' } }] })
    expect([log.authorsNumBooksChangedIds.size, log.authorsRemovedFromBooks, log.seriesRemovedFromBooks]).toEqual([0, [], []])
  })
})

test('filter data loaded: a name in another case is another author, linked in place of the old one (as legacy)', async () => {
  const s = await setup()
  s.putMedia('A/01.mp3')
  s.put('A/metadata.json', metadata({}))
  await s.add('A')
  s.put('A/metadata.json', metadata({ authors: ['ann'] }))
  await s.rescan('A')
  expect((await s.book('A')).authors.map((author) => author.name)).toEqual(['ann'])
})

describe('authors and series after a scan', () => {
  async function renamed(change: (s: Awaited<ReturnType<typeof setup>>) => Promise<unknown> | void) {
    const s = await setup()
    s.putMedia('Book/01.mp3')
    s.put('Book/metadata.json', metadata({}))
    await s.add('Book')
    const old = (await s.deps.db.select().from(authors).where(eq(authors.libraryId, s.libraryId)))[0]!
    const oldSeries = (await s.deps.db.select().from(series).where(eq(series.libraryId, s.libraryId)))[0]!
    await change(s)
    s.calls.length = 0
    s.put('Book/metadata.json', metadata({ authors: ['Bob'], series: ['Other'] }))
    const log = new RecordingLog()
    await s.rescan('Book', log)
    return { ...s, log, old, oldSeries }
  }

  test('an author renamed in metadata.json: the old one is deleted and author_removed emitted', async () => {
    const s = await renamed(() => {})
    expect(s.log.authorsRemovedFromBooks).toEqual([s.old.id])
    s.calls.length = 0
    await s.sc.books.checkAuthorsRemovedFromBooks(s.libraryId, s.log)
    expect(s.events()).toEqual([{ event: 'author_removed', data: { id: s.old.id, libraryId: s.libraryId } }])
    expect((await s.deps.db.select().from(authors).where(eq(authors.libraryId, s.libraryId))).map((a) => a.name)).toEqual(['Bob'])
    expect(s.deps.filterData.get(s.libraryId)!.authors.map((a) => a.name)).toEqual(['Bob'])
    expect(s.log.lines).toContain('Removed 1 authors')
  })

  test.each(['asin', 'description', 'imagePath'] as const)('an author with a %s is kept', async (column) => {
    const s = await renamed((s) => s.deps.db.update(authors).set({ [column]: 'x' }).where(eq(authors.libraryId, s.libraryId)))
    await s.sc.books.checkAuthorsRemovedFromBooks(s.libraryId, s.log)
    expect(s.events().map((e) => e.event)).toEqual(['author_added'])
  })

  test('an author and a series with another book are kept; the author gets a new count', async () => {
    const s = await renamed(async (s) => {
      s.putMedia('Second/01.mp3')
      s.put('Second/metadata.json', metadata({}))
      await s.add('Second')
    })
    s.calls.length = 0
    await s.finish(s.log)
    expect(s.events()).toEqual([{ event: 'authors_num_books_updated', data: { libraryId: s.libraryId, authors: [{ id: s.old.id, numBooks: 1 }] } }])
    expect(s.log.authorsNumBooksChangedIds.size).toBe(0)
  })

  test('an emptied series is deleted, its feeds closed, then series_removed emitted', async () => {
    const s = await renamed(() => {})
    s.calls.length = 0
    const closed = spyOn(s.deps.feeds, 'closeFeedsForEntityIds').mockImplementation(async () => {
      expect(s.events()).toEqual([])
    })
    await s.sc.books.checkSeriesRemovedFromBooks(s.libraryId, s.log)
    expect(closed).toHaveBeenCalledWith([s.oldSeries.id])
    expect(s.events()).toEqual([{ event: 'series_removed', data: { id: s.oldSeries.id, libraryId: s.libraryId } }])
    expect(s.deps.filterData.get(s.libraryId)!.series.map((se) => se.name)).toEqual(['Other'])
    expect(s.log.lines).toContain('Removed 1 series')
  })

  test('nothing to do: no events', async () => {
    const s = await setup()
    const log = new RecordingLog()
    log.authorsNumBooksChangedIds.add('gone')
    log.authorsRemovedFromBooks.push('gone')
    log.seriesRemovedFromBooks.push('gone')
    await s.finish(log)
    expect(s.events()).toEqual([])
  })
})

describe('storeMetadataWithItem', () => {
  test('metadata.json goes into the folder and the library files; the next scan finds nothing new', async () => {
    const s = await setup({ storeMetadataWithItem: true })
    s.putMedia('Book/01.mp3')
    const item = (await s.add('Book'))!
    const path = join(s.dir, 'Book/metadata.json')
    expect(JSON.parse(readFileSync(path, 'utf8')).title).toBe('Tiny')
    const row = await s.rowAt('Book')
    expect(row.libraryFiles![1]).toMatchObject({ ino: String(statSync(path, { bigint: true }).ino), metadata: { path, relPath: 'metadata.json', size: statSync(path).size }, fileType: 'metadata' })
    expect(row.size).toBe(statSync(path).size + statSync(join(s.dir, 'Book/01.mp3')).size)
    expect(existsSync(s.metadataDir(item.id))).toBe(false)
    const [data] = await s.found()
    expect(await data!.checkLibraryItemData(row, new RecordingLog())).toBe(false)

    s.put('Book/desc.txt', 'A description')
    const settings = { ...s.settings, metadataPrecedence: ['absMetadata', 'txtFiles'] }
    const [changed] = await s.found()
    const existing = await s.rowAt('Book')
    await changed!.checkLibraryItemData(existing, new RecordingLog())
    await s.sc.books.rescanExistingBookLibraryItem(existing, changed!, settings, new RecordingLog())
    const again = await s.rowAt('Book')
    expect(again.libraryFiles!.find((lf) => lf.metadata.path === path)!.metadata.size).toBe(statSync(path).size)
    expect(await (await s.found())[0]!.checkLibraryItemData(again, new RecordingLog())).toBe(false)
  })

  test('a metadata.json gone right after it was written keeps its stored entry', async () => {
    const s = await setup({ storeMetadataWithItem: true })
    s.putMedia('Book/01.mp3')
    await s.add('Book')
    const entry = async () => (await s.rowAt('Book')).libraryFiles!.find((lf) => lf.metadata.filename === 'metadata.json')!
    const before = await entry()
    s.put('Book/desc.txt', 'A description')
    const write = spyOn(fsPromises, 'writeFile').mockResolvedValueOnce(undefined)
    const existing = await s.rowAt('Book')
    const [data] = await s.found()
    await data!.checkLibraryItemData(existing, new RecordingLog())
    rmSync(join(s.dir, 'Book/metadata.json'))
    await s.sc.books.rescanExistingBookLibraryItem(existing, data!, s.settings, new RecordingLog())
    write.mockRestore()
    expect(await entry()).toEqual(before)
  })

  test('an item that is a single file keeps it in the metadata folder', async () => {
    const s = await setup({ storeMetadataWithItem: true, storeCoverWithItem: true })
    s.putMedia('Single.m4b', 'tiny-chapters.m4b')
    const item = (await s.add('Single.m4b'))!
    expect(readdirSync(s.metadataDir(item.id)).sort()).toEqual(['cover.png', 'metadata.json'])
    expect(item.libraryFiles).toHaveLength(1)
    expect(readdirSync(s.dir)).toEqual(['Single.m4b'])
  })

  test('a metadata.json that cannot be written is logged; the item is still saved', async () => {
    const s = await setup()
    s.putMedia('Book/01.mp3')
    const { id } = (await s.add('Book'))!
    rmSync(join(s.metadataDir(id), 'metadata.json'))
    mkdirSync(join(s.metadataDir(id), 'metadata.json'))
    s.put('Book/desc.txt', 'A description')
    const log = new RecordingLog()
    await s.rescan('Book', log)
    expect((await s.book('Book')).description).toBe('A description')
    expect(log.lines.some((line) => line.startsWith(`Failed to save json file at "${join(s.metadataDir(id), 'metadata.json')}"`))).toBe(true)
  })
})

describe('covers', () => {
  const m4b = (embeddedCoverArt: string | null) => ({ embeddedCoverArt, metadata: { path: join(MEDIA, 'tiny-chapters.m4b') } }) as AudioFileObject
  const warned = () => logs.warn.mock.calls.map((args) => String(args[1]))

  test('embedded: cover.jpg, or cover.png for a png, with no other file left', async () => {
    const s = await setup()
    expect(await saveEmbeddedCoverArt(s.sc, [m4b(null)], 'one', null)).toBeNull()
    const purged = spyOn(s.deps.areas.items.cache, 'purgeCoverCache')
    expect(await saveEmbeddedCoverArt(s.sc, [m4b(null), m4b('mjpeg')], 'one', null)).toBe(join(s.metadataDir('one'), 'cover.jpg'))
    expect(purged).toHaveBeenCalledWith('one')
    expect(await saveEmbeddedCoverArt(s.sc, [m4b('png')], 'two', null)).toBe(join(s.metadataDir('two'), 'cover.png'))
    expect(readdirSync(s.metadataDir('one'))).toEqual(['cover.jpg'])
    expect([...readFileSync(join(s.metadataDir('one'), 'cover.jpg')).subarray(0, 2)]).toEqual([0xff, 0xd8])
  })

  test('embedded: an existing cover is never replaced', async () => {
    const s = await setup()
    mkdirSync(s.metadataDir('one'), { recursive: true })
    const path = join(s.metadataDir('one'), 'cover.jpg')
    writeFileSync(path, 'mine')
    expect(await saveEmbeddedCoverArt(s.sc, [m4b('mjpeg')], 'one', null)).toBeNull()
    expect(readFileSync(path, 'utf8')).toBe('mine')
    expect(warned()).toEqual([`[CoverManager] Extract embedded cover art but cover already exists for "${path}" - bail`])
  })

  test('embedded: a cover that appears during the extraction is not replaced', async () => {
    const s = await setup()
    const path = join(s.metadataDir('one'), 'cover.jpg')
    spyOn(s.deps.media, 'extractCoverArt').mockImplementation(async (_file, output) => {
      writeFileSync(output, 'extracted')
      writeFileSync(path, 'uploaded')
      return output
    })
    expect(await saveEmbeddedCoverArt(s.sc, [m4b('mjpeg')], 'one', null)).toBeNull()
    expect(readFileSync(path, 'utf8')).toBe('uploaded')
    expect(readdirSync(s.metadataDir('one'))).toEqual(['cover.jpg'])
  })

  test('embedded: a failed or cut-off extraction leaves no file', async () => {
    const s = await setup()
    spyOn(s.deps.media, 'extractCoverArt').mockImplementation(async (_file, output) => {
      writeFileSync(output, 'half')
      return false
    })
    expect(await saveEmbeddedCoverArt(s.sc, [m4b('mjpeg')], 'one', null)).toBeNull()
    expect(readdirSync(s.metadataDir('one'))).toEqual([])
  })

  test.each([
    [true, true],
    [false, false]
  ])('storeCoverWithItem %p: in the item folder: %p', async (storeCoverWithItem, inFolder) => {
    const s = await setup({ storeCoverWithItem })
    const folder = mkdtempSync(join(root, 'item-'))
    expect(await saveEmbeddedCoverArt(s.sc, [m4b('mjpeg')], 'one', folder)).toBe(join(inFolder ? folder : s.metadataDir('one'), 'cover.jpg'))
    expect(await saveEmbeddedCoverArt(s.sc, [m4b('mjpeg')], 'single', null)).toBe(join(s.metadataDir('single'), 'cover.jpg'))
  })

  test('ebook: .jpeg is saved as .jpg; an existing cover is not replaced; a missing entry leaves no file', async () => {
    const s = await setup()
    const path = join(root, 'covers.epub')
    writeFileSync(path, zip({ 'a.jpeg': 'jpeg bytes', 'b.png': 'png bytes', noext: 'plain' }))
    const save = (ebookCoverPath: string | undefined, id: string) => saveEbookCoverArt(s.sc, { path, ebookFormat: 'epub', metadata: null, ebookCoverPath }, id, null)
    expect(await save(undefined, 'none')).toBeNull()
    expect(await saveEbookCoverArt(s.sc, null, 'none', null)).toBeNull()
    expect(await save('a.jpeg', 'one')).toBe(join(s.metadataDir('one'), 'cover.jpg'))
    expect(await save('noext', 'two')).toBe(join(s.metadataDir('two'), 'cover.jpg'))
    expect(await save('b.png', 'three')).toBe(join(s.metadataDir('three'), 'cover.png'))
    expect(readFileSync(join(s.metadataDir('one'), 'cover.jpg'), 'utf8')).toBe('jpeg bytes')
    writeFileSync(join(s.metadataDir('one'), 'cover.jpg'), 'mine')
    expect(await save('a.jpeg', 'one')).toBeNull()
    expect(readFileSync(join(s.metadataDir('one'), 'cover.jpg'), 'utf8')).toBe('mine')
    // The reader takes a path that is not an entry for a folder, and says it was extracted.
    writeFileSync(path, zip({ 'folder.jpg/a.txt': 'text' }))
    for (const entry of ['gone.jpg', 'folder.jpg']) {
      expect(await save(entry, 'four')).toBeNull()
      expect(readdirSync(s.metadataDir('four'))).toEqual([])
    }
  })

  test('scannerFindCovers: the second result is tried when the first fails; the setting off: no search', async () => {
    const s = await setup({ scannerFindCovers: true, scannerCoverProvider: 'audible' })
    s.putMedia('Book/01.mp3')
    s.put('Book/metadata.json', metadata({ authors: ['Ann', 'Bob'] }))
    const find = spyOn(s.deps.areas.metadata.bookFinder, 'findCovers').mockResolvedValue(['http://one', 'http://two', 'http://three'])
    const download = spyOn(s.deps.areas.items.covers, 'downloadCoverFromUrlNew').mockResolvedValueOnce({ error: 'no' }).mockResolvedValue({ cover: '/covers/found.jpg' })
    const log = new RecordingLog()
    const item = (await s.add('Book', log))!
    expect(item.media.coverPath).toBe('/covers/found.jpg')
    expect(find.mock.calls).toEqual([['audible', 'Book', 'Ann, Bob', { titleDistance: 2, authorDistance: 2 }]])
    expect(download.mock.calls).toEqual([['http://one', item.id, join(s.dir, 'Book')], ['http://two', item.id, join(s.dir, 'Book')]])
    expect(log.lines).toContain('Failed to download cover from url "http://one" | Attempt 1 no')

    // An existing book without a cover searches too.
    await s.deps.db.update(books).set({ coverPath: null }).where(eq(books.id, item.mediaId!))
    expect((await s.rescan('Book')).wasUpdated).toBe(true)
    expect((await s.book('Book')).coverPath).toBe('/covers/found.jpg')

    find.mockClear()
    s.deps.settings.serverSettings.scannerFindCovers = false
    s.putMedia('Second/01.mp3')
    expect((await s.add('Second'))!.media.coverPath).toBeNull()
    expect(find).not.toHaveBeenCalled()
  })
})

// Upstream #4415, #5020, #5568. Legacy compares inodes only: it adds a second entry for a file whose stored inode is old, and never drops one.
describe('stored audio files that do not fit the files on disk (not as legacy)', () => {
  const twoTracks = async () => {
    const s = await setup()
    s.putMedia('Book/01.mp3')
    s.putMedia('Book/02.mp3')
    const { media } = (await s.add('Book'))!
    const stored = (media as BookExpanded).audioFiles!
    const store = (audioFiles: AudioFileObject[]) => s.deps.db.update(books).set({ audioFiles }).where(eq(books.id, media.id))
    const inos = () => ['01.mp3', '02.mp3'].map((name) => String(statSync(join(s.dir, 'Book', name), { bigint: true }).ino))
    const rescanned = async () => {
      const probe = spyOn(s.deps.media, 'ffprobeJson')
      const { libraryItem, wasUpdated } = await s.rescan('Book')
      const book = libraryItem.media as BookExpanded
      const probed = probe.mock.calls.length
      probe.mockRestore()
      expect((await s.rescan('Book')).wasUpdated).toBe(false) // repaired once
      return { book, audioFiles: book.audioFiles!, wasUpdated, probed }
    }
    return { ...s, stored, store, inos, rescanned }
  }
  const paths = (audioFiles: AudioFileObject[]) => audioFiles.map((af) => af.metadata.filename)

  test('an old inode is replaced without probing the file; order and disabled tracks stay', async () => {
    const s = await twoTracks()
    const [one, two] = s.stored
    await s.store([{ ...one!, ino: '1', index: -1, exclude: true, manuallyVerified: true }, { ...two!, ino: '2', index: 1 }])
    const { audioFiles, wasUpdated, probed } = await s.rescanned()
    expect([wasUpdated, probed]).toEqual([true, 0])
    expect(audioFiles.map((af) => af.ino)).toEqual(s.inos())
    expect(audioFiles).toMatchObject([{ index: -1, exclude: true, manuallyVerified: true }, { index: 1, exclude: false }])
  })

  test('two entries with the inodes of each other keep their own files', async () => {
    const s = await twoTracks()
    const [one, two] = s.stored
    await s.store([{ ...one!, ino: two!.ino }, { ...two!, ino: one!.ino }])
    const { audioFiles } = await s.rescanned()
    expect(paths(audioFiles)).toEqual(['01.mp3', '02.mp3'])
    expect(audioFiles.map((af) => af.ino)).toEqual(s.inos())
  })

  test('several entries for one file: one is left, and the duration is right again', async () => {
    const s = await twoTracks()
    const [one, two] = s.stored
    await s.store([{ ...one!, ino: '1', duration: 500 }, { ...one!, ino: '3', duration: 400 }, one!, two!])
    const { audioFiles, book } = await s.rescanned()
    expect(paths(audioFiles)).toEqual(['01.mp3', '02.mp3'])
    expect(audioFiles[0]).toMatchObject({ ino: one!.ino, duration: one!.duration })
    expect(book.duration).toBeCloseTo(one!.duration + two!.duration)
  })

  test('of two entries for one file the enabled one stays, with what the file holds now', async () => {
    const s = await twoTracks()
    const [one, two] = s.stored
    const old = { ...one!, ino: '1', duration: 500, metadata: { ...one!.metadata, size: 1 } }
    await s.store([old, { ...one!, exclude: true }, two!])
    const { audioFiles } = await s.rescanned()
    expect(audioFiles).toMatchObject([{ ino: one!.ino, exclude: false, duration: one!.duration, metadata: { size: one!.metadata.size } }, {}])
    expect(audioFiles).toHaveLength(2)
  })

  test('an entry whose file is neither at its path nor under its inode goes, as after an m4b conversion', async () => {
    const s = await twoTracks()
    const [one, two] = s.stored
    await s.store([one!, two!, { ...two!, ino: '9', metadata: { ...two!.metadata, filename: '03.mp3', path: join(s.dir, 'Book/03.mp3') } }])
    const { audioFiles } = await s.rescanned()
    expect(paths(audioFiles)).toEqual(['01.mp3', '02.mp3'])
  })

  test('a file replaced by rename whose stored inode was old already: one entry', async () => {
    const s = await twoTracks()
    const [one, two] = s.stored
    await s.store([{ ...one!, ino: '1' }, two!])
    s.putMedia('Book/new.tmp', 'tiny-chapters.m4b')
    renameSync(join(s.dir, 'Book/new.tmp'), join(s.dir, 'Book/01.mp3'))
    const { audioFiles } = await s.rescanned()
    expect(audioFiles).toHaveLength(2)
    expect(audioFiles.find((af) => af.metadata.filename === '01.mp3')).toMatchObject({ ino: s.inos()[0]!, codec: 'aac' })
  })

  test('the folder is renamed and the stored inodes are old: the entries follow', async () => {
    const s = await twoTracks()
    await s.store(s.stored.map((af, i) => ({ ...af, ino: String(i), manuallyVerified: true })))
    renameSync(join(s.dir, 'Book'), join(s.dir, 'Moved'))
    const [data] = await s.found()
    const { libraryItem } = await s.rescanWith(await s.rowAt('Book'), data!)
    expect((libraryItem.media as BookExpanded).audioFiles!.map((af) => [af.metadata.path, af.manuallyVerified])).toEqual(['01.mp3', '02.mp3'].map((name) => [join(s.dir, 'Moved', name), true]))
  })

  test('a track moved over another one: one track is left, with the moved file', async () => {
    const s = await twoTracks()
    s.putMedia('Book/01.mp3', 'tiny-chapters.m4b')
    await s.rescan('Book')
    renameSync(join(s.dir, 'Book/01.mp3'), join(s.dir, 'Book/02.mp3'))
    const { libraryItem } = await s.rescan('Book')
    expect((libraryItem.media as BookExpanded).audioFiles).toMatchObject([{ codec: 'aac', index: 1, metadata: { filename: '02.mp3' } }])
    expect(libraryItem.libraryFiles).toHaveLength(1)
  })

  test('a file that cannot be probed now keeps its track', async () => {
    const s = await twoTracks()
    const [one, two] = s.stored
    await s.store([{ ...one!, ino: '1', metadata: { ...one!.metadata, size: 1 } }, two!])
    spyOn(s.deps.media, 'ffprobeJson').mockRejectedValueOnce(new Error('EIO'))
    expect(paths(((await s.rescan('Book')).libraryItem.media as BookExpanded).audioFiles!)).toEqual(['01.mp3', '02.mp3'])
    expect(((await s.rescan('Book')).libraryItem.media as BookExpanded).audioFiles!.map((af) => af.ino)).toEqual(s.inos())
  })

  /** As after a remount: the inodes stored for the book's tracks, and for the files of its item, are old. */
  const oldInodes = async (s: Awaited<ReturnType<typeof setup>>, ofItem: boolean, change: (audioFiles: AudioFileObject[]) => AudioFileObject[]) => {
    const { id, mediaId, libraryFiles } = await s.rowAt('Book')
    const old = <T extends { ino: string }>(files: T[]) => files.map((file) => ({ ...file, ino: `old ${file.ino}` }))
    const audioFiles = old(change((await s.book('Book')).audioFiles!))
    if (ofItem) await s.deps.db.update(libraryItems).set({ libraryFiles: old(libraryFiles!) }).where(eq(libraryItems.id, id))
    await s.deps.db.update(books).set({ audioFiles }).where(eq(books.id, mediaId!))
    return audioFiles
  }

  test.each([
    ['of the tracks and the item are old', 'Book', true],
    // With the item's inodes old too, nothing would tell that this is the same folder.
    ['of the tracks are old, and the folder is renamed', 'Moved', false]
  ])('the inodes %s: no probe; order, disabled tracks and duration stay', async (_name, folder, ofItem) => {
    const s = await setup()
    for (const name of ['01', '02', '03']) s.put(`Book/${name}.mp3`, taggedMp3({ TIT2: name }))
    await s.add('Book')
    const stored = await oldInodes(s, ofItem, ([one, two, three]) => [{ ...three!, index: 1 }, { ...one!, index: 2 }, { ...two!, index: -1, exclude: true }])
    if (folder !== 'Book') renameSync(join(s.dir, 'Book'), join(s.dir, folder))
    const probe = spyOn(s.deps.media, 'ffprobeJson')
    await s.rescanWith(await s.rowAt('Book'), (await s.found())[0]!)
    expect(probe).not.toHaveBeenCalled()
    const { audioFiles, duration } = await s.book(folder)
    const path = (name: string) => join(s.dir, folder, name)
    expect(audioFiles!.map((af) => [af.metadata.path, af.ino, af.index, af.exclude])).toEqual(
      ([['03.mp3', 1, false], ['01.mp3', 2, false], ['02.mp3', -1, true]] as const).map(([name, index, exclude]) => [path(name), String(statSync(path(name), { bigint: true }).ino), index, exclude])
    )
    expect(duration).toBeCloseTo(stored[0]!.duration + stored[1]!.duration)
    expect((await s.rescan(folder)).wasUpdated).toBe(false)
  })

  test('a file edited in place that keeps size and time is probed', async () => {
    const s = await setup()
    s.put('Book/01.mp3', taggedMp3({ TIT2: 'One' }))
    await s.add('Book')
    const { mtime } = statSync(join(s.dir, 'Book/01.mp3'))
    // A whole number of milliseconds: `utimes` rounds.
    utimesSync(join(s.dir, 'Book/01.mp3'), mtime, mtime)
    await s.rescan('Book')
    s.put('Book/01.mp3', taggedMp3({ TIT2: 'Two' }))
    utimesSync(join(s.dir, 'Book/01.mp3'), mtime, mtime)
    await s.rescan('Book')
    expect((await s.book('Book')).audioFiles).toMatchObject([{ metaTags: { tagTitle: 'Two' } }])
  })

  // The user's choice belongs to the recording: it goes where the file goes.
  describe.each(RENAMES)('$name', ({ renames, after, episodes }) => {
    const names = ['01.mp3', '02.mp3', '03.mp3'].slice(0, episodes.length)
    test.each(names)('%s was disabled: each file has one track, that recording stays disabled, and a second rescan changes nothing', async (disabled) => {
      const s = await setup()
      // Of different sizes: with size and time the same, a swap looks like new inodes.
      for (const [i, name] of names.entries()) s.put(`Book/${name}`, taggedMp3({ TIT2: name, COMM: 'x'.repeat(i) }))
      const { media } = (await s.add('Book'))!
      const stored = (media as BookExpanded).audioFiles!.map((af) => (af.metadata.filename === disabled ? { ...af, exclude: true, index: -1 } : af))
      await s.deps.db.update(books).set({ audioFiles: stored }).where(eq(books.id, media.id))
      renameAll(join(s.dir, 'Book'), renames)
      await s.rescan('Book')
      const tracks = (await s.book('Book')).audioFiles!.map((af) => [af.metadata.path, af.metaTags.tagTitle, af.exclude, af.ino])
      expect(tracks.sort()).toEqual(
        Object.entries(after).map(([name, was]) => {
          const path = join(s.dir, 'Book', name)
          return [path, was, was === disabled, String(statSync(path, { bigint: true }).ino)]
        })
      )
      const before = s.dump()
      expect((await s.rescan('Book')).wasUpdated).toBe(false)
      expect(s.dump()).toEqual(before)
    })
  })

  // Legacy keeps the entry of a deleted file, and Linux gives its inode to a new one.
  test.each(['first', 'last'])('a disabled file is renamed, and the entry of a deleted file, listed %s, has its inode: it stays disabled', async (position) => {
    const s = await twoTracks()
    const [one, two] = s.stored
    const deleted = { ...two!, metadata: { ...two!.metadata, filename: '00.mp3', path: join(s.dir, 'Book/00.mp3'), relPath: '00.mp3', size: 1 } }
    const tracks = [one!, { ...two!, exclude: true, index: -1 }]
    await s.store(position === 'first' ? [deleted, ...tracks] : [...tracks, deleted])
    renameAll(join(s.dir, 'Book'), { '02.mp3': '03.mp3' })
    const { audioFiles } = await s.rescanned()
    expect(audioFiles.map((af) => [af.metadata.path, af.exclude])).toEqual([[join(s.dir, 'Book/01.mp3'), false], [join(s.dir, 'Book/03.mp3'), true]])
  })

  test('a disabled file renamed while another one takes its name: only the renamed one is disabled', async () => {
    const s = await setup()
    s.put('Book/01.mp3', taggedMp3({ TIT2: 'old' }))
    const { media } = (await s.add('Book'))!
    await s.deps.db.update(books).set({ audioFiles: (media as BookExpanded).audioFiles!.map((af) => ({ ...af, exclude: true })) }).where(eq(books.id, media.id))
    renameAll(join(s.dir, 'Book'), { '01.mp3': '02.mp3' })
    s.put('Book/01.mp3', taggedMp3({ TIT2: 'a new one' }))
    await s.rescan('Book')
    expect((await s.book('Book')).audioFiles!.map((af) => [af.metadata.filename, af.metaTags.tagTitle, af.exclude])).toEqual([['01.mp3', 'a new one', false], ['02.mp3', 'old', true]])
  })

  test.each([
    ['an old path', (path: string, ino: string) => ({ path: `${path}.old`, ino })],
    ['an old inode', (path: string) => ({ path, ino: '1' })]
  ])('the main ebook is stored with %s: repaired, and not replaced by another ebook', async (_name, change) => {
    const s = await setup()
    s.put('Book/b.pdf', 'x')
    await s.add('Book')
    s.put('Book/a.epub', 'y')
    await s.rescan('Book')
    const { id, ebookFile } = await s.book('Book')
    const { path, ino } = change(ebookFile!.metadata.path, ebookFile!.ino)
    const stale = { ...ebookFile!, ino, metadata: { ...ebookFile!.metadata, path } }
    await s.deps.db.update(books).set({ ebookFile: stale }).where(eq(books.id, id))
    const [data] = await s.found()
    expect([data!.hasStaleEbookFile(stale), data!.hasStaleEbookFile(ebookFile), data!.hasStaleEbookFile(null)]).toEqual([true, false, false])
    await s.rescan('Book')
    expect((await s.book('Book')).ebookFile).toMatchObject({ ino: ebookFile!.ino, ebookFormat: 'pdf', metadata: { path: join(s.dir, 'Book/b.pdf') } })
    expect((await s.rescan('Book')).wasUpdated).toBe(false)
  })

  test('the folder is renamed and the main ebook has an old inode: it follows', async () => {
    const s = await setup()
    s.put('Book/b.pdf', 'x')
    await s.add('Book')
    s.put('Book/a.epub', 'y')
    await s.rescan('Book')
    const { id, ebookFile } = await s.book('Book')
    await s.deps.db.update(books).set({ ebookFile: { ...ebookFile!, ino: '1' } }).where(eq(books.id, id))
    renameSync(join(s.dir, 'Book'), join(s.dir, 'Moved'))
    await s.rescanWith(await s.rowAt('Book'), (await s.found())[0]!)
    expect((await s.book('Moved')).ebookFile).toMatchObject({ ino: ebookFile!.ino, metadata: { path: join(s.dir, 'Moved/b.pdf') } })
  })

  test('the old inode of the ebook is replaced; it stays the main ebook', async () => {
    const s = await setup()
    s.put('Book/book.epub', 'x')
    const { media } = (await s.add('Book'))!
    const { ebookFile } = media as BookExpanded
    await s.deps.db.update(books).set({ ebookFile: { ...ebookFile!, ino: '1' } }).where(eq(books.id, media.id))
    const { libraryItem } = await s.rescan('Book')
    expect((libraryItem.media as BookExpanded).ebookFile!.ino).toBe(ebookFile!.ino)
    expect(libraryItem.libraryFiles).toMatchObject([{ isSupplementary: false }])
  })
})

// Upstream #5438: legacy goes on serving the old picture.
describe('a cover replaced under its name (not as legacy)', () => {
  const withCover = async () => {
    const s = await setup()
    s.putMedia('Book/01.mp3')
    s.put('Book/cover.jpg', 'image')
    const { id } = (await s.add('Book'))!
    const cached = join(s.deps.config.metadataPath, 'cache/covers', `${id}_400.webp`)
    mkdirSync(join(cached, '..'), { recursive: true })
    writeFileSync(cached, 'old picture')
    return { ...s, cached }
  }

  test('changed in place: the cached versions go and the item counts as updated', async () => {
    const s = await withCover()
    const before = await s.rowAt('Book')
    s.put('Book/cover.jpg', 'another image')
    const { wasUpdated, libraryItem } = await s.rescan('Book')
    expect(wasUpdated).toBe(true)
    expect(libraryItem.updatedAt.valueOf()).toBeGreaterThan(before.updatedAt.valueOf())
    expect(existsSync(s.cached)).toBe(false)
  })

  test('another image takes its place: the cached versions go too', async () => {
    const s = await withCover()
    s.put('Book/art.jpg', 'another image')
    rmSync(join(s.dir, 'Book/cover.jpg'))
    await s.rescan('Book')
    expect((await s.book('Book')).coverPath).toBe(join(s.dir, 'Book/art.jpg'))
    expect(existsSync(s.cached)).toBe(false)
  })

  test('another image or nothing changed: the cache stays', async () => {
    const s = await withCover()
    s.put('Book/other.jpg', 'image')
    expect((await s.rescan('Book')).wasUpdated).toBe(false)
    expect(existsSync(s.cached)).toBe(true)
  })

  test('the cache cannot be purged: nothing is saved, and the next scan tries again', async () => {
    const s = await withCover()
    s.put('Book/cover.jpg', 'another image')
    const before = s.dump()
    spyOn(s.deps.areas.items.cache, 'purgeCoverCache').mockRejectedValueOnce(Object.assign(new Error('EACCES: no access'), { code: 'EACCES' }))
    await expect(s.rescan('Book')).rejects.toThrow('EACCES')
    expect(s.dump()).toEqual(before)
    expect((await s.rescan('Book')).wasUpdated).toBe(true)
    expect(existsSync(s.cached)).toBe(false)
  })
})

// Upstream #4874.
describe('an ebook the user made supplementary (not as legacy)', () => {
  const ebooks = async (s: Awaited<ReturnType<typeof setup>>) => [(await s.book('Book')).ebookFile?.metadata.filename ?? null, (await s.rowAt('Book')).libraryFiles!.filter((lf) => lf.isSupplementary !== null).map((lf) => [lf.metadata.filename, lf.isSupplementary])]
  /** As `PATCH /items/:id/ebook/:ino/status` leaves it. */
  const supplementary = async (...files: string[]) => {
    const s = await setup()
    for (const file of files) file.endsWith('.mp3') ? s.putMedia(file) : s.put(file, 'x')
    await s.add('Book')
    const { mediaId, id, libraryFiles } = await s.rowAt('Book')
    await s.deps.db.update(books).set({ ebookFile: null }).where(eq(books.id, mediaId!))
    await s.deps.db.update(libraryItems).set({ libraryFiles: libraryFiles!.map((lf) => (lf.isSupplementary === false ? { ...lf, isSupplementary: true } : lf)) }).where(eq(libraryItems.id, id))
    return s
  }

  test('stays supplementary when the audio file is replaced', async () => {
    const s = await supplementary('Book/01.mp3', 'Book/book.pdf')
    s.putMedia('Book/01.mp3', 'tiny-chapters.m4b')
    await s.rescan('Book')
    expect(await ebooks(s)).toEqual([null, [['book.pdf', true]]])
  })

  test('an ebook added later becomes the main ebook', async () => {
    const s = await supplementary('Book/01.mp3', 'Book/a.epub')
    s.put('Book/b.pdf', 'x')
    await s.rescan('Book')
    expect(await ebooks(s)).toEqual(['b.pdf', [['a.epub', true], ['b.pdf', false]]])
  })

  test('the main ebook is deleted: a supplementary one takes its place (as legacy)', async () => {
    const s = await setup()
    s.putMedia('Book/01.mp3')
    s.put('Book/a.epub', 'x')
    s.put('Book/b.pdf', 'x')
    await s.add('Book')
    rmSync(join(s.dir, 'Book/a.epub'))
    await s.rescan('Book')
    expect(await ebooks(s)).toEqual(['b.pdf', [['b.pdf', false]]])
  })

  test('a book without audio takes it (as legacy), and is not missing', async () => {
    const s = await supplementary('Book/a.epub')
    await s.rescan('Book')
    expect(await ebooks(s)).toEqual(['a.epub', [['a.epub', false]]])
    expect((await s.rowAt('Book')).isMissing).toBe(false)
  })
})

// Upstream #5311.
describe('the duration of a book with disabled tracks (not as legacy)', () => {
  test('counts the enabled tracks, also when no file changed', async () => {
    const s = await setup()
    s.putMedia('Book/01.mp3')
    s.putMedia('Book/02.mp3')
    const { media } = (await s.add('Book'))!
    const [one, two] = (media as BookExpanded).audioFiles!
    await s.deps.db.update(books).set({ audioFiles: [{ ...one!, exclude: true, index: -1 }, { ...two!, index: 1 }] }).where(eq(books.id, media.id))
    expect((await s.rescan('Book')).wasUpdated).toBe(true)
    expect((await s.book('Book')).duration).toBe(two!.duration)
    expect((await s.rescan('Book')).wasUpdated).toBe(false)
    s.putMedia('Book/03.mp3')
    await s.rescan('Book')
    expect(await s.book('Book')).toMatchObject({ duration: two!.duration * 2, audioFiles: [{ exclude: true }, {}, {}] })
  })
})

// Legacy's class is the oracle.
describe('updateAudioFileFromScan (legacy AudioFile.updateFromScan)', async () => {
  // @ts-expect-error legacy CommonJS, no types
  const LegacyAudioFile = (await import('../../../legacy/server/objects/files/AudioFile')).default as new (file: unknown) => { updateFromScan(file: unknown): boolean; toJSON(): AudioFileObject }
  const file = (fields: Partial<AudioFileObject> = {}): AudioFileObject =>
    ({ index: 1, ino: '1', metadata: { filename: '01.mp3', ext: '.mp3', path: '/a/01.mp3', relPath: '01.mp3', size: 1, mtimeMs: 1, ctimeMs: 1, birthtimeMs: 1 }, addedAt: 1, updatedAt: 1, trackNumFromMeta: 1, discNumFromMeta: null, trackNumFromFilename: 1, discNumFromFilename: null, manuallyVerified: true, exclude: true, error: null, format: 'mp3', duration: 1, bitRate: 1, language: null, codec: 'mp3', timeBase: '1/1', channels: 1, channelLayout: 'mono', chapters: [], embeddedCoverArt: null, metaTags: { tagTitle: 'One', tagAlbum: 'Album' }, mimeType: 'audio/mpeg', ...fields }) as AudioFileObject
  const scanned = file({ index: null as never, ino: '2', manuallyVerified: false, exclude: false, addedAt: 9, updatedAt: 9, codec: 'aac', duration: 2, metadata: { filename: '1.m4b', ext: '.m4b', path: '/a/1.m4b', relPath: '1.m4b', size: 2, mtimeMs: 2, ctimeMs: 2, birthtimeMs: 2 }, chapters: [{ id: 0, start: 0, end: 1, title: 'c' }], mimeType: 'audio/mp4' })

  test.each<[string, AudioFileObject, AudioFileObject]>([
    ['everything new', file(), { ...scanned, metaTags: { tagTitle: 'Two' } }],
    ['a tag removed from the file stays', file(), { ...scanned, metaTags: { tagTitle: 'One' } }],
    ['a tag added', file(), { ...scanned, metaTags: { tagTitle: 'One', tagAlbum: 'Album', tagGenre: 'G' } }],
    ['chapters gone', file({ chapters: scanned.chapters }), { ...scanned, chapters: [] }],
    ['an old row without a birth time', file({ metadata: { ...file().metadata, birthtimeMs: undefined as never } }), scanned]
  ])('%s', (_name, existing, update) => {
    const legacy = new LegacyAudioFile(structuredClone(existing))
    legacy.updateFromScan(new LegacyAudioFile(structuredClone(update)))
    expect(JSON.stringify(updateAudioFileFromScan(existing, update))).toBe(JSON.stringify(legacy.toJSON()))
  })
})
