import { describe, expect, mock, spyOn, test } from 'bun:test'
import { eq } from 'drizzle-orm'
import { authors, books, collections, libraries, libraryFolders, libraryItems, playbackSessions, series } from '../../src/db/schema'
import type { LibraryItemCleanup } from '../../src/services/libraries/writes'
import { login, makeApp, useTempDir } from '../auth/helpers'
import { fixtureItemIds, fixtureUser } from '../helpers/fixture-items'
import { recordingPorts, wrongRecipients } from '../helpers/recording-ports'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

useTempDir()

/** A fake of A2's `deps.areas.items` cleanup methods (not merged): records the calls. */
function fakeItems() {
  const calls: Array<[string, ...unknown[]]> = []
  const items: LibraryItemCleanup = {
    handleDeleteLibraryItem: async (...args) => void calls.push(['handleDeleteLibraryItem', ...args]),
    checkRemoveEmptySeries: async (...args) => void calls.push(['checkRemoveEmptySeries', ...args]),
    checkRemoveAuthorsWithNoBooks: async (...args) => void calls.push(['checkRemoveAuthorsWithNoBooks', ...args])
  }
  return { items, calls }
}

async function setup() {
  const rec = recordingPorts()
  const { app, deps } = await makeApp({ ports: rec.ports })
  const all = await deps.libraries.getAllWithFolders()
  const book = all.find((l) => l.mediaType === 'book')!
  const podcast = all.find((l) => l.mediaType === 'podcast')!
  const writes = deps.areas.libraries.writes
  const as = (name: string) => fixtureUser(deps, name)
  const events = () => rec.calls.filter((c) => c.port === 'realtime').map((c) => [c.method, c.args[0]])
  return { app, deps, rec, book, podcast, writes, as, events, ids: fixtureItemIds() }
}
const newDir = () => join(mkdtempSync(join(tmpdir(), 'abs-writes-')), 'lib')

describe('create', () => {
  test('stores the library with its folder, emits library_added to users who can access it, adds the watcher', async () => {
    const { deps, rec, writes, as } = await setup()
    const folder = newDir()
    const result = await writes.create(await as('admin'), { name: 'New', folders: [{ fullPath: folder }], settings: { audiobooksOnly: true } })
    expect(result.ok).toBe(true)
    const json = (result as { ok: true; value: any }).value
    expect(Object.keys(JSON.parse(JSON.stringify(json)))).toEqual(['id', 'name', 'folders', 'displayOrder', 'icon', 'mediaType', 'provider', 'settings', 'lastScan', 'createdAt', 'lastUpdate'])
    expect([json.displayOrder, json.icon, json.provider, json.mediaType, json.settings.audiobooksOnly]).toEqual([3, 'database', 'google', 'book', true])
    expect(json.folders[0].fullPath).toBe(folder)
    expect(existsSync(folder)).toBe(true) // a folder that is not there is created
    expect((await deps.db.select().from(libraryFolders).where(eq(libraryFolders.libraryId, json.id))).map((f) => f.path)).toEqual([folder])

    const added = rec.calls.find((c) => c.method === 'emitter' && c.args[0] === 'library_added')!
    expect(added.args[1]).toEqual(json)
    const filter = added.args[2] as (u: any) => boolean
    expect([await as('root'), await as('user'), await as('restricted')].map(filter)).toEqual([true, true, false]) // restricted only sees the fixture book library
    expect(rec.calls.filter((c) => c.port === 'watcher').map((c) => c.method)).toEqual(['addLibrary'])
  })

  test('a non-admin is 403; invalid bodies are legacy 400s and create nothing', async () => {
    const { deps, writes, as } = await setup()
    expect(await writes.create(await as('user'), { name: 'X', folders: [{ path: newDir() }] })).toEqual({ ok: false, status: 403 })
    const admin = await as('admin')
    const dir = newDir()
    const bad = async (body: object) => (await writes.create(admin, body)) as { ok: false; status: number; message: string }
    expect((await bad({ folders: [{ path: dir }] })).message).toBe('Invalid request. Name must be a string')
    expect((await bad({ name: 'X', folders: [{}] })).message).toBe('Invalid request. Folders must be a non-empty array of objects with path string')
    expect((await bad({ name: 'X', folders: [{ path: dir }], settings: { markAsFinishedPercentComplete: 101 } })).message).toBe('Invalid request. Setting "markAsFinishedPercentComplete" must be between 0 and 100')
    expect((await bad({ name: 'X', folders: [{ path: dir }], provider: 'custom-nope' })).message).toBe('Invalid request. Custom metadata provider does not exist')
    expect((await bad({ name: 'X', folders: [{ path: '/dev/null/x' }] })).message).toBe('Invalid request. Invalid folder directory "/dev/null/x"')
    expect(await deps.db.$count(libraries)).toBe(2)
  })

  // Upstream #5831: legacy stores the expression and then does not start any more.
  test('an invalid autoScanCronExpression is a 400 and creates nothing; an empty or null one is allowed', async () => {
    const { deps, rec, writes, as } = await setup()
    const admin = await as('admin')
    const folder = newDir()
    const create = (autoScanCronExpression: unknown) => writes.create(admin, { name: 'X', folders: [{ path: folder }], settings: { autoScanCronExpression } })
    expect(await create('not a cron')).toEqual({ ok: false, status: 400, message: 'Invalid request. Settings "autoScanCronExpression" must be a valid cron expression' })
    expect(existsSync(folder)).toBe(false)
    expect(await deps.db.$count(libraries)).toBe(2)
    expect(rec.calls).toEqual([])
    for (const allowed of ['', null, '0 0 * * 1-5']) expect((await create(allowed)).ok).toBe(true)
  })
})

describe('update', () => {
  // Upstream #5831
  test('an invalid autoScanCronExpression is a 400 and saves nothing; an empty or null one is allowed', async () => {
    const { deps, rec, book, writes, as } = await setup()
    const admin = await as('admin')
    const { items } = fakeItems()
    const row = async () => (await deps.db.select().from(libraries).where(eq(libraries.id, book.id)))[0]!
    const before = await row()
    for (const autoScanCronExpression of ['not a cron', '61 * * * *', ' ']) {
      expect(await writes.update(admin, book, { name: 'Renamed', settings: { audiobooksOnly: true, autoScanCronExpression } }, items)).toEqual({
        ok: false,
        status: 400,
        message: 'Invalid request. Settings "autoScanCronExpression" must be a valid cron expression'
      })
    }
    expect(await row()).toEqual(before)
    expect(rec.calls).toEqual([])
    for (const autoScanCronExpression of ['0 0 * * *', '', null]) {
      expect((await writes.update(admin, (await deps.libraries.findByIdWithFolders(book.id))!, { settings: { autoScanCronExpression } }, items)).ok).toBe(true)
      expect((await row()).settings!.autoScanCronExpression).toBe(autoScanCronExpression)
    }
  })

  test('a stored invalid autoScanCronExpression sent back unchanged does not block other settings', async () => {
    const { deps, rec, book, writes, as } = await setup()
    const stored = { ...book, settings: { ...book.settings!, autoScanCronExpression: 'not a cron' } }
    const result = await writes.update(await as('admin'), stored, { settings: { autoScanCronExpression: 'not a cron', audiobooksOnly: true } }, fakeItems().items)
    expect(result.ok).toBe(true)
    expect((await deps.db.select().from(libraries).where(eq(libraries.id, book.id)))[0]!.settings!.audiobooksOnly).toBe(true)
    expect(rec.calls.some((c) => c.port === 'cron')).toBe(false)
  })

  test('a scan cron change calls the cron port; a disableWatcher change the watcher port; both emit library_updated and recount the issues', async () => {
    const { deps, rec, book, writes, as, events } = await setup()
    const admin = await as('admin')
    const { items } = fakeItems()
    const reset = spyOn(deps.filterData, 'resetLibraryIssuesFilterData')
    await writes.update(admin, book, { settings: { autoScanCronExpression: '0 0 * * *' } }, items)
    expect(reset).toHaveBeenCalledWith(book.id)
    expect(rec.calls.filter((c) => c.port === 'cron').map((c) => c.method)).toEqual(['updateLibraryScanCron'])
    expect(rec.calls.some((c) => c.port === 'watcher')).toBe(false)
    const updated = rec.calls.find((c) => c.method === 'emitter')!
    expect(updated.args[0]).toBe('library_updated')
    expect([await as('root'), await as('restricted')].map(updated.args[2] as (u: any) => boolean)).toEqual([true, true]) // restricted may see the fixture book library
    expect(events().map((e) => e[0])).toEqual(['emitter'])
    await writes.update(admin, book, { settings: { disableWatcher: true } }, items)
    expect(rec.calls.filter((c) => c.port === 'watcher').map((c) => c.method)).toEqual(['updateLibrary'])
  })

  test('nothing changed: no cron, no watcher, no event, the row is not written', async () => {
    const { deps, rec, book, writes, as } = await setup()
    const before = (await deps.db.select().from(libraries).where(eq(libraries.id, book.id)))[0]!.updatedAt
    await writes.update(await as('admin'), book, { name: book.name, settings: { disableWatcher: false } }, fakeItems().items)
    expect(rec.calls).toEqual([])
    expect((await deps.db.select().from(libraries).where(eq(libraries.id, book.id)))[0]!.updatedAt).toEqual(before)
  })

  test('removing a folder removes each item in it through A2, then the authors and series left empty, then the folder', async () => {
    const { deps, book, writes, as, ids } = await setup()
    const { items, calls } = fakeItems()
    const result = await writes.update(await as('admin'), book, { folders: [] }, items)
    expect(result.ok).toBe(true)
    const removed = calls.filter((c) => c[0] === 'handleDeleteLibraryItem')
    expect(removed.map((c) => c[1]).sort()).toEqual([ids.book1, ids.solo, ids.ebook].sort())
    for (const c of removed) expect(c[3]).toBe(book.id)
    const names = calls.map((c) => c[0])
    expect(names.slice(-2)).toEqual(['checkRemoveAuthorsWithNoBooks', 'checkRemoveEmptySeries']) // after every item
    expect(calls.find((c) => c[0] === 'checkRemoveAuthorsWithNoBooks')![1]).toHaveLength(3)
    expect(calls.find((c) => c[0] === 'checkRemoveEmptySeries')![1]).toHaveLength(1) // Book 1 is in Series A
    expect(await deps.db.$count(libraryFolders, eq(libraryFolders.libraryId, book.id))).toBe(0)
  })

  test('with the real A2 cleanup, the series and authors left empty are gone when the answer comes (legacy races its un-awaited media destroy against this check)', async () => {
    const { deps, book, writes, as } = await setup()
    expect(await deps.db.$count(series)).toBe(1)
    const before = await deps.db.$count(authors)
    expect(before).toBeGreaterThan(0)
    expect((await writes.update(await as('admin'), book, { folders: [] }, deps.areas.items)).ok).toBe(true)
    expect(await deps.db.$count(series)).toBe(0)
    // legacy keeps an author that has an asin, description or image
    expect((await deps.db.select().from(authors)).every((a) => a.asin || a.description || a.imagePath)).toBe(true)
    expect(await deps.db.$count(authors)).toBeLessThan(before)
  })

  test('a non-admin is 403 and writes nothing', async () => {
    const { deps, rec, book, writes, as } = await setup()
    expect(await writes.update(await as('user'), book, { name: 'x' }, fakeItems().items)).toEqual({ ok: false, status: 403 })
    expect(rec.calls).toEqual([])
    expect((await deps.db.select().from(libraries).where(eq(libraries.id, book.id)))[0]!.name).toBe(book.name)
  })
})

describe('update inputs that crash legacy (P2-R26, porting/libraries.md)', () => {
  test('a falsy provider that is not a string is ignored: the rename is applied and the answer is 200', async () => {
    const { deps, book, writes, as } = await setup()
    for (const provider of [false, 0]) {
      const result = await writes.update(await as('admin'), book, { name: `Renamed ${provider}`, provider }, fakeItems().items)
      expect(result.ok).toBe(true)
    }
    const row = (await deps.db.select().from(libraries).where(eq(libraries.id, book.id)))[0]!
    expect([row.name, row.provider]).toEqual(['Renamed 0', book.provider])
  })

  test.each([[[null]], [[{}]], [[{ path: 5 }]]])('folders %j answers the 500 page and writes nothing', async (folders) => {
    const { app, deps, book } = await setup()
    const token = (await (await login(app, 'admin')).json()).user.accessToken
    const res = await app.request(`/audiobookshelf/api/libraries/${book.id}`, {
      method: 'PATCH',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Renamed', folders })
    })
    expect(res.status).toBe(500)
    const row = (await deps.db.select().from(libraries).where(eq(libraries.id, book.id)))[0]!
    expect(row.name).toBe(book.name)
    expect(await deps.db.$count(libraryFolders, eq(libraryFolders.libraryId, book.id))).toBe(1)
  })
})

describe('delete', () => {
  test('removes the library: watcher, collections, every item through A2, sessions keep a null libraryId, library_removed, filter data dropped', async () => {
    const { deps, rec, book, writes, as, ids } = await setup()
    await deps.areas.libraries.stats.getFilterData('book', book.id)
    const sessionsBefore = (await deps.db.select({ id: playbackSessions.id, at: playbackSessions.updatedAt }).from(playbackSessions).where(eq(playbackSessions.libraryId, book.id)))
    const { items, calls } = fakeItems()
    const result = await writes.delete(await as('admin'), book, items)
    expect(result.ok).toBe(true)
    expect(rec.calls.filter((c) => c.port === 'watcher').map((c) => c.method)).toEqual(['removeLibrary'])
    expect(calls.map((c) => c[0])).toEqual(['handleDeleteLibraryItem', 'handleDeleteLibraryItem', 'handleDeleteLibraryItem'])
    expect(calls.map((c) => c[1]).sort()).toEqual([ids.book1, ids.solo, ids.ebook].sort())
    expect(await deps.db.$count(libraries, eq(libraries.id, book.id))).toBe(0)
    expect(await deps.db.$count(collections)).toBe(0) // deleted, not left with a null libraryId (the foreign key alone would only null it)
    expect(await deps.db.$count(playbackSessions, eq(playbackSessions.libraryId, book.id))).toBe(0) // legacy nulls them explicitly; the foreign key (set null) would too
    expect(await deps.db.$count(playbackSessions)).toBe(3) // the sessions stay
    // Sequelize's `Model.update` stamps `updatedAt` on the sessions it nulls
    expect(sessionsBefore.length).toBeGreaterThan(0)
    for (const before of sessionsBefore) expect((await deps.db.select({ at: playbackSessions.updatedAt }).from(playbackSessions).where(eq(playbackSessions.id, before.id)))[0]!.at!.getTime()).toBeGreaterThan(before.at!.getTime())
    const removed = rec.calls.find((c) => c.method === 'emitter')!
    expect(removed.args[0]).toBe('library_removed')
    expect(wrongRecipients([removed])).toEqual([])
    expect(deps.filterData.get(book.id)).toBeUndefined()
    // the remaining library moves up to display order 1
    expect((await deps.db.select().from(libraries))[0]!.displayOrder).toBe(1)
  })

  test('a non-admin is 403 and nothing is removed', async () => {
    const { deps, book, writes, as } = await setup()
    expect(await writes.delete(await as('user'), book, fakeItems().items)).toEqual({ ok: false, status: 403 })
    expect(await deps.db.$count(libraries)).toBe(2)
  })
})

describe('removeLibraryItemsWithIssues (legacy LibraryController.js:652-735)', () => {
  test('an item with isMissing set goes through A2 once, the others stay; then its authors and series are checked and numIssues is 0', async () => {
    const { deps, book, writes, as, ids } = await setup()
    await deps.areas.libraries.stats.getFilterData('book', book.id)
    deps.sqlite.run('UPDATE libraryItems SET isMissing = 1 WHERE id = ?', [ids.book1])
    await deps.filterData.resetLibraryIssuesFilterData(book.id)
    expect(deps.filterData.get(book.id)!.numIssues).toBe(1)
    const bookId = (await deps.db.select().from(libraryItems).where(eq(libraryItems.id, ids.book1)))[0]!.mediaId
    const authorIds = deps.sqlite.query<{ authorId: string }, [string]>('SELECT authorId FROM bookAuthors WHERE bookId = ?').all(bookId!).map((r) => r.authorId)
    const seriesIds = deps.sqlite.query<{ seriesId: string }, [string]>('SELECT seriesId FROM bookSeries WHERE bookId = ?').all(bookId!).map((r) => r.seriesId)
    const { items, calls } = fakeItems()
    expect(await writes.removeLibraryItemsWithIssues(await as('admin'), book, items)).toBe(true)
    expect(calls).toEqual([
      ['handleDeleteLibraryItem', ids.book1, [bookId], book.id],
      ['checkRemoveAuthorsWithNoBooks', authorIds],
      ['checkRemoveEmptySeries', seriesIds]
    ])
    expect(deps.filterData.get(book.id)!.numIssues).toBe(0)
  })

  test('invalid items count too; none: nothing is called; a non-admin is refused', async () => {
    const { deps, book, writes, as, ids } = await setup()
    const { items, calls } = fakeItems()
    expect(await writes.removeLibraryItemsWithIssues(await as('admin'), book, items)).toBe(true)
    expect(calls).toEqual([])
    deps.sqlite.run('UPDATE libraryItems SET isInvalid = 1 WHERE id = ?', [ids.solo])
    await writes.removeLibraryItemsWithIssues(await as('root'), book, items)
    expect(calls[0]).toEqual(['handleDeleteLibraryItem', ids.solo, expect.any(Array), book.id])
    expect(await writes.removeLibraryItemsWithIssues(await as('user'), book, items)).toBe(false)
  })

  test('the route reaches A2 through deps.areas.items', async () => {
    const { app, deps, book, ids } = await setup()
    const { items, calls } = fakeItems()
    Object.assign(deps.areas.items, items)
    deps.sqlite.run('UPDATE libraryItems SET isMissing = 1 WHERE id = ?', [ids.ebook])
    const token = (await (await login(app, 'admin')).json()).user.accessToken
    const res = await app.request(`/audiobookshelf/api/libraries/${book.id}/issues`, { method: 'DELETE', headers: { authorization: `Bearer ${token}` } })
    expect(res.status).toBe(200)
    expect(calls[0]![1]).toBe(ids.ebook)
  })
})

describe('narrators', () => {
  const id = (name: string) => encodeURIComponent(Buffer.from(name).toString('base64'))
  test('rename moves the name on every book that has it (appended, no duplicate), updates the filter data and emits items_updated', async () => {
    const { deps, rec, book, writes, as, ids } = await setup()
    const filter = await deps.areas.libraries.stats.getFilterData('book', book.id)
    const result = await writes.updateNarrator(await as('admin'), book, id('Narrator One'), { name: 'Narrator Two' })
    expect(result).toEqual({ ok: true, value: { updated: 1 } })
    const narrators = (await deps.db.select({ n: books.narrators }).from(books).orderBy(books.title)).map((r) => r.n)
    expect(narrators.some((n) => n?.includes('Narrator One'))).toBe(false)
    expect(filter.narrators).toEqual(['Narrator Two', 'Narrator Two']) // legacy splices the new name in place, so the cached list holds it twice until it is rebuilt
    const emitted = rec.calls.find((c) => c.method === 'libraryItemsEmitter')!
    expect(emitted.args[0]).toBe('items_updated')
    expect((emitted.args[1] as Array<{ id: string }>).map((i) => i.id)).toEqual([ids.solo])
  })

  test('renaming a narrator to itself on a book where it is the only one writes nothing (Sequelize deep-equal), yet counts the item', async () => {
    const { deps, book, writes, as, ids } = await setup()
    const before = (await deps.db.select({ at: books.updatedAt, n: books.narrators }).from(books).innerJoin(libraryItems, eq(libraryItems.mediaId, books.id)).where(eq(libraryItems.id, ids.solo)))[0]!
    expect(await writes.updateNarrator(await as('admin'), book, id('Narrator One'), { name: 'Narrator One' })).toEqual({ ok: true, value: { updated: 1 } })
    const after = (await deps.db.select({ at: books.updatedAt, n: books.narrators }).from(books).innerJoin(libraryItems, eq(libraryItems.mediaId, books.id)).where(eq(libraryItems.id, ids.solo)))[0]!
    expect(after).toEqual(before)
  })

  test('remove drops the name; a name nobody has updates nothing and emits nothing', async () => {
    const { deps, rec, book, writes, as } = await setup()
    expect(await writes.removeNarrator(await as('root'), book, id('Narrator Two'))).toEqual({ ok: true, value: { updated: 1 } })
    expect((await deps.db.select({ n: books.narrators }).from(books)).some((r) => r.n?.includes('Narrator Two'))).toBe(false)
    rec.calls.length = 0
    expect(await writes.removeNarrator(await as('root'), book, id('Nobody'))).toEqual({ ok: true, value: { updated: 0 } })
    expect(rec.calls).toEqual([])
  })

  test('needs the update permission (403) and a name (400)', async () => {
    const { book, writes, as } = await setup()
    expect(await writes.updateNarrator(await as('user'), book, id('Narrator One'), { name: 'x' })).toEqual({ ok: false, status: 403 })
    expect(await writes.removeNarrator(await as('guest'), book, id('Narrator One'))).toEqual({ ok: false, status: 403 })
    expect(await writes.updateNarrator(await as('admin'), book, id('Narrator One'), {})).toEqual({ ok: false, status: 400, message: 'Invalid request payload. Name not specified.' })
  })
})

describe('scan', () => {
  test('the route answers 200 first and the scan port gets the library and force; a scan that fails is only logged, the issue count is not reset', async () => {
    const { app, deps, rec, book } = await setup()
    const seen: unknown[] = []
    rec.ports.scan.scan = async (library, force) => {
      seen.push([library.id, force])
      throw new Error('scanner down')
    }
    const reset = spyOn(deps.filterData, 'resetLibraryIssuesFilterData')
    const token = (await (await login(app, 'admin')).json()).user.accessToken
    const res = await app.request(`/audiobookshelf/api/libraries/${book.id}/scan?force=1`, { method: 'POST', headers: { authorization: `Bearer ${token}` } })
    expect(res.status).toBe(200)
    await Bun.sleep(10)
    expect(seen).toEqual([[book.id, true]])
    expect(reset).not.toHaveBeenCalled()
  })

  test('service: scan, then resetLibraryIssuesFilterData and the log line', async () => {
    const { deps, rec, book, writes } = await setup()
    const scan = mock(async () => {})
    rec.ports.scan.scan = scan
    const reset = spyOn(deps.filterData, 'resetLibraryIssuesFilterData')
    await writes.scan(book, false)
    expect(scan).toHaveBeenCalledWith(book, false)
    expect(reset).toHaveBeenCalledWith(book.id)
  })
})

describe('reorder, remove-metadata, podcast titles', () => {
  test('reorder rewrites display orders, answers every library sorted; a body that is not valid is 400', async () => {
    const { book, podcast, writes, as } = await setup()
    const result = (await writes.reorder(await as('admin'), [{ id: book.id, newOrder: 2 }, { id: podcast.id, newOrder: 1 }])) as { ok: true; value: { libraries: Array<{ id: string; displayOrder: number }> } }
    expect(result.value.libraries.map((l) => [l.id, l.displayOrder])).toEqual([[podcast.id, 1], [book.id, 2]])
    expect(await writes.reorder(await as('admin'), [{ id: 'nope', newOrder: 1 }])).toEqual({ ok: false, status: 400, message: 'Library not found with id nope' })
    expect(((await writes.reorder(await as('admin'), {})) as { ok: false }).ok).toBe(false)
  })

  test('remove-metadata deletes the metadata file of each item that lists one and counts them', async () => {
    const { deps, book, writes, as, ids } = await setup()
    const dir = mkdtempSync(join(tmpdir(), 'abs-meta-'))
    const file = join(dir, 'metadata.json')
    await Bun.write(file, '{}')
    const files = [{ ino: '1', metadata: { filename: 'metadata.json', ext: '.json', path: file, relPath: 'metadata.json', size: 2, mtimeMs: 0, ctimeMs: 0, birthtimeMs: 0 }, isSupplementary: null, addedAt: 0, updatedAt: 0, fileType: 'metadata' }]
    deps.sqlite.run('UPDATE libraryItems SET libraryFiles = ? WHERE id = ?', [JSON.stringify(files), ids.solo])
    expect(await writes.removeAllMetadataFiles(await as('admin'), book, undefined)).toEqual({ ok: true, value: { found: 1, removed: 1 } })
    expect(await Bun.file(file).exists()).toBe(false)
    expect(await writes.removeAllMetadataFiles(await as('admin'), book, undefined)).toEqual({ ok: true, value: { found: 1, removed: 1 } }) // the entry still lists it; a missing file removes cleanly
    expect(await writes.removeAllMetadataFiles(await as('admin'), book, 'abs')).toEqual({ ok: true, value: { found: 0 } })
    expect(await writes.removeAllMetadataFiles(await as('user'), book, undefined)).toEqual({ ok: false, status: 403 })
  })

  test('podcast-titles lists title, itunesId, item and library; admin only', async () => {
    const { deps, podcast, writes, as, ids } = await setup()
    const result = (await writes.getPodcastTitles(await as('admin'), podcast)) as { ok: true; value: { podcasts: unknown[] } }
    expect(result.value.podcasts).toEqual([{ title: 'Fixture Podcast', itunesId: deps.sqlite.query<{ itunesId: string | null }, []>('SELECT itunesId FROM podcasts').get()!.itunesId, libraryItemId: ids.podcast, libraryId: podcast.id }])
    expect(await writes.getPodcastTitles(await as('user'), podcast)).toEqual({ ok: false, status: 403 })
  })
})

describe('download', () => {
  const get = async (app: Awaited<ReturnType<typeof setup>>['app'], libraryId: string, query: string, user = 'user') => {
    const token = (await (await login(app, user as 'user')).json()).user.accessToken
    return app.request(`/audiobookshelf/api/libraries/${libraryId}/download${query}`, { headers: { authorization: `Bearer ${token}` } })
  }

  test('a user without the download permission is 403, before ids are looked at; with it, a zip', async () => {
    const { app, deps, book, ids } = await setup()
    expect((await get(app, book.id, `?ids=${ids.book1}`)).status).toBe(200)
    deps.sqlite.run(`UPDATE users SET permissions = json_set(permissions, '$.download', json('false')) WHERE username = 'user'`)
    expect((await get(app, book.id, `?ids=${ids.book1}`)).status).toBe(403)
    expect((await get(app, book.id, '')).status).toBe(403) // not the 400 for a missing ids
  })

  test('ids must be a string (400); an item from another library or an unknown id is 404 when nothing is left', async () => {
    const { app, book, ids } = await setup()
    expect((await get(app, book.id, '')).status).toBe(400)
    expect((await get(app, book.id, `?ids[]=${ids.book1}`)).status).toBe(400)
    expect((await get(app, book.id, `?ids=${ids.podcast}`)).status).toBe(404)
  })
})
