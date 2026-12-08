import { describe, expect, spyOn, test } from 'bun:test'
import { eq } from 'drizzle-orm'
import { authors, bookAuthors, bookSeries, libraryItems, series } from '../../src/db/schema'
import { getFilteredLibraryItems, getForAuthor, getLibraryItemsForSeries } from '../../src/services/queries/library-items-book-filters'
import { makeApp, useTempDir } from '../auth/helpers'
import { fixtureItemIds, fixtureJson, fixtureUser } from '../helpers/fixture-items'

useTempDir()

async function setup() {
  const { deps } = await makeApp()
  const ids = fixtureItemIds()
  const item = async (id: string) => (await deps.libraryItems.getExpandedById(id))!
  const seriesA = (await deps.db.select().from(series).where(eq(series.name, 'Series A')))[0]!
  const authorTwo = (await deps.db.select().from(authors).where(eq(authors.name, 'Author Two')))[0]!
  const titleOf = (list: Array<{ media: { title: string | null } }>) => list.map((i) => i.media.title)
  return { deps, ids, item, seriesA, authorTwo, titleOf, user: (name: string) => fixtureUser(deps, name) }
}

/** Every SQL statement `fn` prepares, while it runs. */
async function preparedSql(deps: Awaited<ReturnType<typeof makeApp>>['deps'], fn: () => Promise<unknown>) {
  const spy = spyOn(deps.sqlite, 'prepare')
  try {
    await fn()
    return spy.mock.calls.map((c) => String(c[0]))
  } finally {
    spy.mockRestore()
  }
}
// The filtered query, not the media loads that follow it.
const orderByOf = (statements: string[]) => statements.filter((s) => s.includes('from "books" inner join')).map((s) => s.slice(s.indexOf(' order by ')))

const linkSeries = (deps: Awaited<ReturnType<typeof makeApp>>['deps'], id: string, bookId: string, seriesId: string, sequence: string | null) =>
  deps.db.insert(bookSeries).values({ id, sequence, createdAt: new Date(), bookId, seriesId })

describe('getLibraryItemsForSeries (legacy libraryItemsBookFilters.getLibraryItemsForSeries)', () => {
  test('Series A as user: Book 1, expanded as getExpandedById loads it, plus the filtered series with its sequence', async () => {
    const { deps, item, ids, seriesA, user } = await setup()
    expect(await getLibraryItemsForSeries(deps.db, seriesA, await user('user'))).toEqual([{ ...(await item(ids.book1)), series: { id: seriesA.id, name: 'Series A', sequence: '1' } }])
  })

  test('as tagged: nothing (Book 1 carries the blocked tag)', async () => {
    const { deps, seriesA, user } = await setup()
    expect(await getLibraryItemsForSeries(deps.db, seriesA, await user('tagged'))).toEqual([])
  })

  test('numeric sequence order, NULL last, equal sequences in bookSeries row order', async () => {
    const { deps, seriesA, user, titleOf } = await setup()
    const solo = (await deps.libraryItems.getExpandedById(fixtureItemIds().solo))!
    const ebook = (await deps.libraryItems.getExpandedById(fixtureItemIds().ebook))!
    await deps.db.update(bookSeries).set({ sequence: '10' }).where(eq(bookSeries.seriesId, seriesA.id))
    await linkSeries(deps, 'bs-solo', solo.mediaId!, seriesA.id, '2')
    await linkSeries(deps, 'bs-ebook', ebook.mediaId!, seriesA.id, '2')
    expect(titleOf(await getLibraryItemsForSeries(deps.db, seriesA, await user('user')))).toEqual(['Book Solo', 'Ebook Only', 'Book 1'])
    await deps.db.update(bookSeries).set({ sequence: null }).where(eq(bookSeries.id, 'bs-solo'))
    expect(titleOf(await getLibraryItemsForSeries(deps.db, seriesA, await user('user')))).toEqual(['Ebook Only', 'Book 1', 'Book Solo'])
  })

  test("ORDER BY is legacy's `CAST(series.bookSeries.sequence AS FLOAT) ASC NULLS LAST`, ties in bookSeries row order", async () => {
    const { deps, seriesA, user } = await setup()
    const u = await user('user')
    expect(orderByOf(await preparedSql(deps, () => getLibraryItemsForSeries(deps.db, seriesA, u)))).toEqual([' order by CAST("bookSeries"."sequence" AS FLOAT) ASC NULLS LAST, "bookSeries".rowid ASC'])
  })
})

describe('getForAuthor (legacy LibraryItem.getForAuthor)', () => {
  test('Author Two as user: Book Solo; as tagged: nothing (Book Solo is explicit)', async () => {
    const { deps, authorTwo, ids, item, user } = await setup()
    expect(await getForAuthor(deps.db, authorTwo, await user('user'))).toEqual([await item(ids.solo)])
    expect(await getForAuthor(deps.db, authorTwo, await user('tagged'))).toEqual([])
  })

  test('newest item first, equal createdAt in reverse row order', async () => {
    const { deps, authorTwo, ids, user, titleOf } = await setup()
    for (const [id, bookOf] of [['ba-ebook', ids.ebook], ['ba-book1', ids.book1]] as const) {
      const mediaId = (await deps.libraryItems.getExpandedById(bookOf))!.mediaId!
      await deps.db.insert(bookAuthors).values({ id, createdAt: new Date(), bookId: mediaId, authorId: authorTwo.id })
    }
    // Fixture createdAt: Book Solo < Ebook Only < Book 1.
    expect(titleOf(await getForAuthor(deps.db, authorTwo, await user('user')))).toEqual(['Book 1', 'Ebook Only', 'Book Solo'])
    await deps.db.update(libraryItems).set({ createdAt: new Date('2020-01-01T00:00:00Z') })
    expect(titleOf(await getForAuthor(deps.db, authorTwo, await user('user')))).toEqual(['Book 1', 'Ebook Only', 'Book Solo'])
  })

  test("ORDER BY is legacy's `libraryItem.createdAt DESC`, ties by libraryItems rowid in the same direction", async () => {
    const { deps, authorTwo, user } = await setup()
    const u = await user('user')
    expect(orderByOf(await preparedSql(deps, () => getForAuthor(deps.db, authorTwo, u)))).toEqual([' order by "libraryItems"."createdAt" desc, "libraryItems".rowid desc'])
  })
})

describe('getFilteredLibraryItems (legacy libraryItemsBookFilters.getFilteredLibraryItems, series and authors groups)', () => {
  test("series group: each item's `series` equals legacy's media.metadata.series for GET /items?filter=series.<id>", async () => {
    const { deps, user } = await setup()
    const legacy = fixtureJson<Record<string, { results: Array<{ id: string; media: { metadata: { series: unknown } } }> }>>('series-filter-items.json')
    const rows = await deps.db.select().from(series)
    expect(rows.map((r) => r.id).sort()).toEqual(Object.keys(legacy).sort())
    for (const s of rows) {
      const { libraryItems: items } = await getFilteredLibraryItems(deps.db, s.libraryId!, await user('root'), 'series', s.id, null, false, false, [], null, null)
      expect(items.map((i) => i.id)).toEqual(legacy[s.id]!.results.map((r) => r.id))
      for (const [n, i] of items.entries()) {
        expect(Object.keys(i.series!)).toEqual(['id', 'name', 'sequence'])
        expect(i.series).toEqual(legacy[s.id]!.results[n]!.media.metadata.series as never)
      }
    }
  })

  test('series group: an empty sequence is null (legacy `|| null`); the authors group sets no series', async () => {
    const { deps, seriesA, authorTwo, user } = await setup()
    await deps.db.update(bookSeries).set({ sequence: '' }).where(eq(bookSeries.seriesId, seriesA.id))
    const u = await user('user')
    expect((await getLibraryItemsForSeries(deps.db, seriesA, u))[0]!.series).toEqual({ id: seriesA.id, name: 'Series A', sequence: null })
    expect('series' in (await getForAuthor(deps.db, authorTwo, u))[0]!).toBe(false)
  })

  test('a book linked twice to the series is one item, counted once (legacy distinct)', async () => {
    const { deps, seriesA, ids, user, titleOf } = await setup()
    // Fresh installs have UNIQUE (bookId, seriesId); databases from before v2.15.0 can hold duplicate links.
    deps.sqlite.run('CREATE TABLE bs_copy AS SELECT * FROM bookSeries')
    deps.sqlite.run('DROP TABLE bookSeries')
    deps.sqlite.run('ALTER TABLE bs_copy RENAME TO bookSeries')
    const book1 = (await deps.libraryItems.getExpandedById(ids.book1))!
    await linkSeries(deps, 'bs-dup', book1.mediaId!, seriesA.id, '1')
    const result = await getFilteredLibraryItems(deps.db, seriesA.libraryId!, await user('user'), 'series', seriesA.id, null, false, false, [], null, null)
    expect([titleOf(result.libraryItems), result.count]).toEqual([['Book 1'], 1])
  })

  test('a book linked twice to the author is one item, counted once (legacy distinct)', async () => {
    const { deps, authorTwo, ids, user, titleOf } = await setup()
    // Same as bookSeries: drop the UNIQUE (bookId, authorId) a fresh install has, so a duplicate link can exist.
    // `legacy_alter_table`: newer SQLite re-checks the `authors` triggers that name bookAuthors during the rename and fails.
    deps.sqlite.run('PRAGMA legacy_alter_table = ON')
    deps.sqlite.run('CREATE TABLE ba_copy AS SELECT * FROM bookAuthors')
    deps.sqlite.run('DROP TABLE bookAuthors')
    deps.sqlite.run('ALTER TABLE ba_copy RENAME TO bookAuthors')
    deps.sqlite.run('PRAGMA legacy_alter_table = OFF')
    const solo = (await deps.libraryItems.getExpandedById(ids.solo))!
    await deps.db.insert(bookAuthors).values({ id: 'ba-dup', createdAt: new Date(), bookId: solo.mediaId!, authorId: authorTwo.id })
    expect((await deps.db.select().from(bookAuthors).where(eq(bookAuthors.authorId, authorTwo.id))).length).toBe(2)
    const u = await user('user')
    expect(titleOf(await getForAuthor(deps.db, authorTwo, u))).toEqual(['Book Solo'])
    const result = await getFilteredLibraryItems(deps.db, authorTwo.libraryId!, u, 'authors', authorTwo.id, 'addedAt', true, false, [], null, null)
    expect([titleOf(result.libraryItems), result.count]).toEqual([['Book Solo'], 1])
  })

  test('groups, values and options S6 does not port fail loudly instead of answering wrong', async () => {
    const { deps, seriesA, user } = await setup()
    const u = await user('user')
    const run = (group: string, value: string, sortBy: string | null = null, collapse = false, include: string[] = []) => getFilteredLibraryItems(deps.db, seriesA.libraryId!, u, group, value, sortBy, false, collapse, include, null, null)
    await expect(run('series', 'no-series')).rejects.toThrow('not ported yet')
    await expect(run('genres', 'x')).rejects.toThrow('not ported yet')
    await expect(run('series', seriesA.id, 'media.metadata.title')).rejects.toThrow('not ported yet')
    await expect(run('authors', 'x', null, true)).rejects.toThrow('not ported yet')
    await expect(run('series', seriesA.id, null, false, ['rssfeed'])).rejects.toThrow('not ported yet')
  })

  test('count is the total; limit and offset page the items', async () => {
    const { deps, authorTwo, ids, user, titleOf } = await setup()
    for (const [id, bookOf] of [['ba-ebook', ids.ebook], ['ba-book1', ids.book1]] as const) {
      const mediaId = (await deps.libraryItems.getExpandedById(bookOf))!.mediaId!
      await deps.db.insert(bookAuthors).values({ id, createdAt: new Date(), bookId: mediaId, authorId: authorTwo.id })
    }
    const u = await user('user')
    const page = await getFilteredLibraryItems(deps.db, authorTwo.libraryId!, u, 'authors', authorTwo.id, 'addedAt', true, false, [], 1, 1)
    expect([titleOf(page.libraryItems), page.count]).toEqual([['Ebook Only'], 3])
    // `limit` 0 means none (legacy `limit || null`).
    const rest = await getFilteredLibraryItems(deps.db, authorTwo.libraryId!, u, 'authors', authorTwo.id, 'addedAt', true, false, [], 0, 1)
    expect([titleOf(rest.libraryItems), rest.count]).toEqual([['Ebook Only', 'Book Solo'], 3])
  })

  test('the series group with addedAt sorts by it first, then by sequence', async () => {
    const { deps, seriesA, ids, user, titleOf } = await setup()
    const ebook = (await deps.libraryItems.getExpandedById(ids.ebook))!
    await linkSeries(deps, 'bs-ebook', ebook.mediaId!, seriesA.id, '0')
    const u = await user('user')
    const asc = await getFilteredLibraryItems(deps.db, seriesA.libraryId!, u, 'series', seriesA.id, 'addedAt', false, false, [], null, null)
    expect(titleOf(asc.libraryItems)).toEqual(['Ebook Only', 'Book 1'])
    const desc = await getFilteredLibraryItems(deps.db, seriesA.libraryId!, u, 'series', seriesA.id, 'addedAt', true, false, [], null, null)
    expect(titleOf(desc.libraryItems)).toEqual(['Book 1', 'Ebook Only'])
    const sql = orderByOf(await preparedSql(deps, () => getFilteredLibraryItems(deps.db, seriesA.libraryId!, u, 'series', seriesA.id, 'addedAt', true, false, [], null, null)))
    expect(sql).toEqual([' order by "libraryItems"."createdAt" desc, CAST("bookSeries"."sequence" AS FLOAT) ASC NULLS LAST, "bookSeries".rowid ASC'])
  })

  test('only items of the given library', async () => {
    const { deps, seriesA, user } = await setup()
    expect((await getFilteredLibraryItems(deps.db, 'other-library', await user('user'), 'series', seriesA.id, null, false, false, [], null, null)).count).toBe(0)
  })
})
