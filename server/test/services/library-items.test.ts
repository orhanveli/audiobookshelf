import { describe, expect, test } from 'bun:test'
import { eq } from 'drizzle-orm'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { authors, bookAuthors, bookSeries, libraryItems, podcastEpisodes, series } from '../../src/db/schema'
import type { BookExpanded, PodcastExpanded } from '../../src/services/library-items'
import { logs, logPrefix, makeApp, useTempDir } from '../auth/helpers'
import { fixtureJson } from '../helpers/fixture-items'

useTempDir()

// Ids of the fixture items, read from the legacy bodies captured for the serializer tests.
const ids = () => ({ solo: fixtureJson('item-book-solo.json').id as string, book1: fixtureJson('item-book-1.json').id as string, ebook: fixtureJson('item-ebook-only.json').id as string, podcast: fixtureJson('item-podcast.json').id as string })
// The fixture's rows are dated when it was built; these are safely before and after any of them.
const BEFORE = new Date('2000-01-01T00:00:00Z')
const AFTER = new Date('2100-01-01T00:00:00Z')
const at = (n: number) => new Date(Date.UTC(2020, 0, 1, 0, 0, n))

/** Link a new author to a book, with explicit `bookAuthors.createdAt`. */
async function addAuthor(deps: Awaited<ReturnType<typeof makeApp>>['deps'], bookId: string, libraryId: string, authorId: string, linkedAt: Date) {
  await deps.db.insert(authors).values({ id: authorId, name: `Name ${authorId}`, createdAt: at(0), updatedAt: at(0), libraryId })
  await deps.db.insert(bookAuthors).values({ id: `ba-${authorId}`, createdAt: linkedAt, bookId, authorId })
}

describe('LibraryItemService.getExpandedById (legacy LibraryItem.getExpandedById)', () => {
  test('book: row fields plus authors and series (with the bookSeries row)', async () => {
    const { deps } = await makeApp()
    const item = (await deps.libraryItems.getExpandedById(ids().book1))!
    const media = item.media as BookExpanded
    expect(item.mediaType).toBe('book')
    expect(media.id).toBe(item.mediaId!)
    expect(media.authors.map((a) => a.name)).toEqual(['Author One'])
    expect(media.series.map((s) => [s.name, s.bookSeries.sequence])).toEqual([['Series A', '1']])
  })

  test('podcast: episodes loaded', async () => {
    const { deps } = await makeApp()
    const media = (await deps.libraryItems.getExpandedById(ids().podcast))!.media as PodcastExpanded
    expect(media.podcastEpisodes).toHaveLength(2)
  })

  test('unknown id and empty id: null; the unknown id is logged like legacy', async () => {
    const { deps } = await makeApp()
    expect(await deps.libraryItems.getExpandedById('')).toBeNull()
    expect(await deps.libraryItems.getExpandedById('nope')).toBeNull()
    expect(logs.error).toHaveBeenCalledWith(logPrefix('ERROR'), '[LibraryItem] Library item not found with id "nope"')
  })

  test('an item whose media row is gone: null', async () => {
    const { deps } = await makeApp()
    deps.sqlite.run('DELETE FROM books WHERE id = (SELECT mediaId FROM libraryItems WHERE id = ?)', [ids().solo])
    expect(await deps.libraryItems.getExpandedById(ids().solo)).toBeNull()
  })

  test('ORDER BY bookAuthors.createdAt: authors follow the link time, not the id or the insertion order', async () => {
    const { deps } = await makeApp()
    const item = (await deps.libraryItems.getExpandedById(ids().book1))!
    const book = item.media as BookExpanded
    // inserted after the existing link; ids sort first and last; link times before and after the existing one
    await addAuthor(deps, book.id, item.libraryId!, 'zzz', BEFORE)
    await addAuthor(deps, book.id, item.libraryId!, 'aaa', AFTER)
    const authorIds = ((await deps.libraryItems.getExpandedById(ids().book1))!.media as BookExpanded).authors.map((a) => a.id)
    expect(authorIds).toEqual(['zzz', book.authors[0]!.id, 'aaa'])
  })

  test('ORDER BY bookSeries.createdAt: series follow the link time, not the id or the insertion order', async () => {
    const { deps } = await makeApp()
    const item = (await deps.libraryItems.getExpandedById(ids().book1))!
    const book = item.media as BookExpanded
    for (const [id, linkedAt] of [['zzz', BEFORE], ['aaa', AFTER]] as const) {
      await deps.db.insert(series).values({ id, name: `S ${id}`, createdAt: at(0), updatedAt: at(0), libraryId: item.libraryId })
      await deps.db.insert(bookSeries).values({ id: `bs-${id}`, sequence: '3', createdAt: linkedAt, bookId: book.id, seriesId: id })
    }
    const seriesIds = ((await deps.libraryItems.getExpandedById(ids().book1))!.media as BookExpanded).series.map((s) => s.id)
    expect(seriesIds).toEqual(['zzz', book.series[0]!.id, 'aaa'])
  })

  test('podcast episodes come in table (insertion) order, which legacy has no ORDER BY for', async () => {
    const { deps } = await makeApp()
    const item = (await deps.libraryItems.getExpandedById(ids().podcast))!
    const podcast = item.media as PodcastExpanded
    const base = podcast.podcastEpisodes[0]!
    // ids descending and dates descending: neither the id nor the date order matches the insertion order
    for (const id of ['zz-episode', 'aa-episode']) await deps.db.insert(podcastEpisodes).values({ ...base, id, createdAt: at(id === 'zz-episode' ? 9 : 1) })
    const episodeIds = ((await deps.libraryItems.getExpandedById(ids().podcast))!.media as PodcastExpanded).podcastEpisodes.map((e) => e.id)
    expect(episodeIds).toEqual([...podcast.podcastEpisodes.map((e) => e.id), 'zz-episode', 'aa-episode'])
  })
})

describe('LibraryItemService.findAllExpandedWhere (legacy LibraryItem.findAllExpandedWhere)', () => {
  test('by ids: every item expanded, books and podcasts alike', async () => {
    const { deps } = await makeApp()
    const found = await deps.libraryItems.findAllExpandedWhere({ ids: [ids().podcast, ids().book1] })
    expect(found.map((i) => i.id).sort()).toEqual([ids().book1, ids().podcast].sort())
    const book = found.find((i) => i.id === ids().book1)!
    expect((book.media as BookExpanded).authors).toHaveLength(1)
    expect(((found.find((i) => i.id === ids().podcast)!).media as PodcastExpanded).podcastEpisodes).toHaveLength(2)
  })

  test('by libraryId, and with both filters ANDed', async () => {
    const { deps } = await makeApp()
    const book1 = (await deps.libraryItems.getExpandedById(ids().book1))!
    const inLibrary = await deps.libraryItems.findAllExpandedWhere({ libraryId: book1.libraryId! })
    expect(inLibrary.map((i) => i.id)).toContain(ids().book1)
    expect(inLibrary.every((i) => i.libraryId === book1.libraryId)).toBe(true)
    expect((await deps.libraryItems.findAllExpandedWhere({ libraryId: book1.libraryId!, ids: [ids().podcast] })).map((i) => i.id)).toEqual([])
  })

  test('no filter: every item; an empty ids list or unknown ids: none', async () => {
    const { deps } = await makeApp()
    expect(await deps.libraryItems.findAllExpandedWhere({})).toHaveLength(4)
    expect(await deps.libraryItems.findAllExpandedWhere({ ids: [] })).toEqual([])
    expect(await deps.libraryItems.findAllExpandedWhere({ ids: ['nope'] })).toEqual([])
  })

  test('a long ids list (past the chunk size) still finds every item', async () => {
    const { deps } = await makeApp()
    const many = [...Array.from({ length: 1200 }, (_, i) => `unknown-${i}`), ids().book1, ...Array.from({ length: 700 }, (_, i) => `other-${i}`), ids().podcast]
    expect((await deps.libraryItems.findAllExpandedWhere({ ids: many })).map((i) => i.id).sort()).toEqual([ids().book1, ids().podcast].sort())
  })

  test('the same id twice (or in two chunks) returns the item once', async () => {
    const { deps } = await makeApp()
    const many = [ids().book1, ...Array.from({ length: 600 }, (_, i) => `unknown-${i}`), ids().book1]
    expect((await deps.libraryItems.findAllExpandedWhere({ ids: many })).map((i) => i.id)).toEqual([ids().book1])
  })

  test('without author links the series link time decides, and equal keys fall back to table order', async () => {
    const { deps } = await makeApp()
    const all = [ids().solo, ids().book1, ids().ebook, ids().podcast]
    const solo = (await deps.libraryItems.getExpandedById(ids().solo))!
    const book1 = (await deps.libraryItems.getExpandedById(ids().book1))!
    deps.sqlite.run('DELETE FROM bookAuthors')
    const byRowid = deps.sqlite.query<{ id: string }, []>(`SELECT id FROM libraryItems WHERE id IN (${all.map((i) => `'${i}'`).join(',')}) ORDER BY rowid`).all().map((r) => r.id)
    // book1 keeps its series link (dated last); solo gets an older one. Items without any link keep table order, first.
    await deps.db.insert(series).values({ id: 's2', name: 'S2', createdAt: at(0), updatedAt: at(0), libraryId: solo.libraryId })
    await deps.db.insert(bookSeries).values({ id: 'bs-s2', sequence: '1', createdAt: BEFORE, bookId: solo.mediaId, seriesId: 's2' })
    await deps.db.update(bookSeries).set({ createdAt: AFTER }).where(eq(bookSeries.bookId, book1.mediaId!))
    const order = (await deps.libraryItems.findAllExpandedWhere({ ids: all })).map((i) => i.id)
    expect(order.slice(0, 2)).toEqual(byRowid.filter((i) => i === ids().ebook || i === ids().podcast))
    expect(order.slice(2)).toEqual([ids().solo, ids().book1])
  })

  test('item order is legacy\'s: the ORDER BY of the joined author links decides, items without authors first', async () => {
    const { deps } = await makeApp()
    const all = [ids().solo, ids().book1, ids().ebook, ids().podcast]
    const book1 = (await deps.libraryItems.getExpandedById(ids().book1))!
    const solo = (await deps.libraryItems.getExpandedById(ids().solo))!
    // Book Solo's author link is dated before everything else, Book 1's after everything else.
    await deps.db.update(bookAuthors).set({ createdAt: BEFORE }).where(eq(bookAuthors.bookId, solo.mediaId!))
    await deps.db.update(bookAuthors).set({ createdAt: AFTER }).where(eq(bookAuthors.bookId, book1.mediaId!))
    const order = (await deps.libraryItems.findAllExpandedWhere({ ids: all })).map((i) => i.id)
    expect(order.indexOf(ids().podcast)).toBeLessThan(order.indexOf(ids().solo))
    expect(order.indexOf(ids().solo)).toBeLessThan(order.indexOf(ids().book1))
    expect(order.at(-1)).toBe(ids().book1)
  })
})

describe('LibraryItemService.getCoverPath (legacy LibraryItem.getCoverPath)', () => {
  test('book and podcast cover paths; unknown item: null and a warning', async () => {
    const { deps } = await makeApp()
    expect(await deps.libraryItems.getCoverPath(ids().solo)).toBe(fixtureJson('item-book-solo.json').media.coverPath)
    expect(await deps.libraryItems.getCoverPath(ids().podcast)).toBe(fixtureJson('item-podcast.json').media.coverPath)
    expect(await deps.libraryItems.getCoverPath('nope')).toBeNull()
    expect(logs.warn).toHaveBeenCalledWith(logPrefix('WARN'), '[LibraryItem] getCoverPath: Library item "nope" does not exist')
  })
})

describe('LibraryItemService.saveMetadataFile (legacy LibraryItem.saveMetadataFile)', () => {
  test('Book Solo: bytes equal the file legacy wrote, in ${METADATA_PATH}/items/<id>/', async () => {
    const { deps, } = await makeApp()
    const item = (await deps.libraryItems.getExpandedById(ids().solo))!
    expect(await deps.libraryItems.saveMetadataFile(item)).toBe(true)
    const written = readFileSync(join(deps.config.metadataPath, 'items', item.id, 'metadata.json'), 'utf8')
    expect(written).toBe(readFileSync(join(import.meta.dir, '../fixtures/metadata-book-solo.json'), 'utf8'))
  })

  test('podcast: legacy\'s podcast key list, same formatting as legacy (2-space JSON, no trailing newline)', async () => {
    const { deps } = await makeApp()
    const item = (await deps.libraryItems.getExpandedById(ids().podcast))!
    await deps.libraryItems.saveMetadataFile(item)
    const text = readFileSync(join(deps.config.metadataPath, 'items', item.id, 'metadata.json'), 'utf8')
    expect(Object.keys(JSON.parse(text))).toEqual(['tags', 'title', 'author', 'description', 'releaseDate', 'genres', 'feedURL', 'imageURL', 'itunesPageURL', 'itunesId', 'itunesArtistId', 'language', 'explicit', 'podcastType'])
    expect(text).toBe(JSON.stringify(JSON.parse(text), null, 2))
    expect(text.endsWith('\n')).toBe(false)
  })

  test('book series are written as "Name #sequence", authors as names', async () => {
    const { deps } = await makeApp()
    const item = (await deps.libraryItems.getExpandedById(ids().book1))!
    await deps.libraryItems.saveMetadataFile(item)
    const json = JSON.parse(readFileSync(join(deps.config.metadataPath, 'items', item.id, 'metadata.json'), 'utf8'))
    expect(json.series).toEqual(['Series A #1'])
    expect(json.authors).toEqual(['Author One'])
  })

  test('storeMetadataWithItem: written into the item folder, added to the item\'s libraryFiles but not saved (legacy), size and mtime saved; a second save with nothing changed leaves the row alone', async () => {
    const { deps } = await makeApp()
    deps.settings.serverSettings.storeMetadataWithItem = true
    const folder = join(deps.config.metadataPath, 'media', 'Book')
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, 'a.txt'), 'abc')
    await deps.db.update(libraryItems).set({ path: folder, isFile: false, libraryFiles: [] }).where(eq(libraryItems.id, ids().solo))
    const item = (await deps.libraryItems.getExpandedById(ids().solo))!
    const before = { updatedAt: item.updatedAt }
    expect(await deps.libraryItems.saveMetadataFile(item)).toBe(true)
    const file = join(folder, 'metadata.json')
    expect(existsSync(file)).toBe(true)
    expect(item.libraryFiles).toHaveLength(1)
    expect(item.libraryFiles![0]!.metadata).toMatchObject({ filename: 'metadata.json', ext: '.json', path: file, relPath: 'metadata.json' })
    // Legacy quirk (porting/items.md): `libraryFiles` is changed in place and never saved, only mtime, ctime and size are.
    const saved = (await deps.libraryItems.getExpandedById(ids().solo))!
    expect(saved.libraryFiles).toEqual([])
    expect(saved.size).toBe(readFileSync(file).length)
    expect(saved.updatedAt.valueOf()).toBeGreaterThan(before.updatedAt.valueOf())
    expect(existsSync(join(deps.config.metadataPath, 'items', ids().solo, 'metadata.json'))).toBe(false)
    // The entry exists only on the in-memory item, so a second save on it refreshes the same entry; nothing changed on disk: no UPDATE, `updatedAt` stays.
    await deps.libraryItems.saveMetadataFile(item)
    expect(item.libraryFiles).toHaveLength(1)
    const again = (await deps.libraryItems.getExpandedById(ids().solo))!
    expect(again.updatedAt.valueOf()).toBe(saved.updatedAt.valueOf())
  })

  test('only the stat column that changed is written, with updatedAt', async () => {
    const { deps } = await makeApp()
    deps.settings.serverSettings.storeMetadataWithItem = true
    const folder = join(deps.config.metadataPath, 'media', 'Book')
    mkdirSync(folder, { recursive: true })
    await deps.db.update(libraryItems).set({ path: folder, isFile: false, libraryFiles: [] }).where(eq(libraryItems.id, ids().solo))
    // First save creates metadata.json, so the row now holds the folder's real mtime, ctime and size.
    await deps.libraryItems.saveMetadataFile((await deps.libraryItems.getExpandedById(ids().solo))!)
    deps.sqlite.run('UPDATE libraryItems SET size = 1 WHERE id = ?', [ids().solo])
    // `UPDATE OF <column>` triggers fire only for columns in the SET list.
    deps.sqlite.run('CREATE TABLE written (col TEXT)')
    for (const col of ['mtime', 'ctime', 'size', 'updatedAt', 'libraryFiles']) deps.sqlite.run(`CREATE TRIGGER t_${col} AFTER UPDATE OF ${col} ON libraryItems BEGIN INSERT INTO written VALUES ('${col}'); END`)
    const row = () => deps.sqlite.query<{ mtime: string; ctime: string; updatedAt: string; size: number }, [string]>('SELECT mtime, ctime, updatedAt, size FROM libraryItems WHERE id = ?').get(ids().solo)!
    const before = row()
    // Overwriting the same file leaves the folder's mtime and ctime alone; only the size column is stale.
    expect(await deps.libraryItems.saveMetadataFile((await deps.libraryItems.getExpandedById(ids().solo))!)).toBe(true)
    expect(deps.sqlite.query<{ col: string }, []>('SELECT col FROM written ORDER BY col').all().map((r) => r.col)).toEqual(['size', 'updatedAt'])
    const after = row()
    expect(after.size).toBe(readFileSync(join(folder, 'metadata.json')).length)
    expect([after.mtime, after.ctime]).toEqual([before.mtime, before.ctime])
    expect(after.updatedAt).not.toBe(before.updatedAt)
  })

  test('storeMetadataWithItem for a single-file item still writes under the metadata path (legacy: !isFile only)', async () => {
    const { deps } = await makeApp()
    deps.settings.serverSettings.storeMetadataWithItem = true
    await deps.db.update(libraryItems).set({ isFile: true }).where(eq(libraryItems.id, ids().solo))
    const item = (await deps.libraryItems.getExpandedById(ids().solo))!
    expect(await deps.libraryItems.saveMetadataFile(item)).toBe(true)
    expect(existsSync(join(deps.config.metadataPath, 'items', ids().solo, 'metadata.json'))).toBe(true)
  })

  test('a folder that cannot be written: false and legacy\'s error log', async () => {
    const { deps } = await makeApp()
    deps.settings.serverSettings.storeMetadataWithItem = true
    await deps.db.update(libraryItems).set({ path: join(deps.config.metadataPath, 'no-such-folder'), isFile: false }).where(eq(libraryItems.id, ids().solo))
    const item = (await deps.libraryItems.getExpandedById(ids().solo))!
    expect(await deps.libraryItems.saveMetadataFile(item)).toBe(false)
    expect(logs.error).toHaveBeenCalledWith(logPrefix('ERROR'), expect.stringContaining('Failed to save json file at'), expect.anything())
  })
})
