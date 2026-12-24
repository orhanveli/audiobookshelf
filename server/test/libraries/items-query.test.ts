import { describe, expect, spyOn, test } from 'bun:test'
import { eq } from 'drizzle-orm'
import { authors, bookSeries, libraryItems, mediaProgresses, series } from '../../src/db/schema'
import { LibraryItemListService, type ItemListOptions } from '../../src/services/libraries/items'
import { decode, parseFilterBy } from '../../src/services/queries/library-filters'
import { getFilteredSeries } from '../../src/services/queries/series-filters'
import { makeApp, useTempDir } from '../auth/helpers'
import { fixtureItemIds, fixtureUser } from '../helpers/fixture-items'

useTempDir()

const enc = (value: string) => encodeURIComponent(Buffer.from(value).toString('base64'))
const opts = (o: Partial<ItemListOptions> = {}): ItemListOptions => ({ sortDesc: false, limit: 0, offset: 0, minified: false, collapseseries: false, include: [], ...o })

async function setup() {
  const { deps } = await makeApp()
  const ids = fixtureItemIds()
  const list = new LibraryItemListService({ db: deps.db, settings: deps.settings, shares: deps.shares })
  const bookLibrary = (await deps.libraries.findByIdWithFolders((await deps.db.select().from(libraryItems).where(eq(libraryItems.id, ids.book1)))[0]!.libraryId!))!
  const podcastLibrary = (await deps.libraries.findByIdWithFolders((await deps.db.select().from(libraryItems).where(eq(libraryItems.id, ids.podcast)))[0]!.libraryId!))!
  const seriesA = (await deps.db.select().from(series).where(eq(series.name, 'Series A')))[0]!
  const titles = (result: { libraryItems: unknown[] }) => (result.libraryItems as Array<{ media: { metadata: { title: string } } }>).map((i) => i.media.metadata.title)
  return { deps, ids, list, bookLibrary, podcastLibrary, seriesA, titles, user: (name: string) => fixtureUser(deps, name) }
}

/** The statements `fn` prepares that carry the library item listing's ORDER BY. */
async function orderByOf(deps: Awaited<ReturnType<typeof makeApp>>['deps'], fn: () => Promise<unknown>) {
  const spy = spyOn(deps.sqlite, 'prepare')
  try {
    await fn()
    return spy.mock.calls.map((c) => String(c[0])).filter((s) => / from "(books|podcasts)" inner join/.test(s) && s.includes(' order by ')).map((s) => s.slice(s.indexOf(' order by ')))
  } finally {
    spy.mockRestore()
  }
}

describe('libraryFilters.decode / parseFilterBy (legacy libraryFilters.js)', () => {
  test('decode reads the base64 the client sends, percent-encoded or not', () => {
    for (const value of ['Fiction', 'Sci-Fi & Fantasy', 'Ünïcode ö', '36320c2b-22ea-40c4-a968-5cedeb9e4b35', '']) {
      expect(decode(enc(value))).toBe(value)
      expect(decode(Buffer.from(value).toString('base64'))).toBe(value)
    }
  })

  test('decode of malformed percent-encoding is null (legacy logs and returns null)', () => {
    expect(decode('%E0%A4%A')).toBeNull()
  })

  test('parseFilterBy: the legacy search groups split at the first dot, anything else is the group itself', () => {
    expect(parseFilterBy(`genres.${enc('Fiction')}`)).toEqual({ filterGroup: 'genres', filterValue: 'Fiction' })
    expect(parseFilterBy(`missing.${enc('asin')}`)).toEqual({ filterGroup: 'missing', filterValue: 'asin' })
    expect(parseFilterBy('issues')).toEqual({ filterGroup: 'issues', filterValue: null })
    expect(parseFilterBy('explicit')).toEqual({ filterGroup: 'explicit', filterValue: null })
    // `abridged` and `explicit` are not search groups: with a dot they stay whole, value null.
    expect(parseFilterBy('abridged.x')).toEqual({ filterGroup: 'abridged.x', filterValue: null })
    expect(parseFilterBy('genres.%E0%A4%A')).toEqual({ filterGroup: 'genres', filterValue: null })
    expect(parseFilterBy(undefined)).toEqual({ filterGroup: null, filterValue: null })
    expect(parseFilterBy('')).toEqual({ filterGroup: null, filterValue: null })
  })
})

describe('LibraryItemListService.getByFilterAndSort: books', () => {
  test('no options: every item the user may see, minified JSON in legacy key order, count = total', async () => {
    const { list, bookLibrary, user, titles } = await setup()
    const result = await list.getByFilterAndSort(bookLibrary, await user('root'), opts())
    expect(result.count).toBe(3)
    expect(titles(result).sort()).toEqual(['Book 1', 'Book Solo', 'Ebook Only'])
    expect(Object.keys(result.libraryItems[0] as object)).toEqual(['id', 'ino', 'oldLibraryItemId', 'libraryId', 'folderId', 'path', 'relPath', 'isFile', 'mtimeMs', 'ctimeMs', 'birthtimeMs', 'addedAt', 'updatedAt', 'isMissing', 'isInvalid', 'mediaType', 'media', 'numFiles', 'size'])
  })

  test('permissions: tagged sees neither the explicit Book Solo nor Book 1 (tag adult); the count follows', async () => {
    const { list, bookLibrary, user, titles } = await setup()
    const result = await list.getByFilterAndSort(bookLibrary, await user('tagged'), opts())
    expect([titles(result), result.count]).toEqual([['Ebook Only'], 1])
  })

  test('limit and offset page the sorted list; count is the total before paging', async () => {
    const { list, bookLibrary, user, titles } = await setup()
    const root = await user('root')
    const sorted = opts({ sortBy: 'media.metadata.title' })
    expect(titles(await list.getByFilterAndSort(bookLibrary, root, { ...sorted, limit: 2, offset: 0 }))).toEqual(['Book 1', 'Book Solo'])
    const page2 = await list.getByFilterAndSort(bookLibrary, root, { ...sorted, limit: 2, offset: 2 })
    expect([titles(page2), page2.count]).toEqual([['Ebook Only'], 3])
  })

  test('a page request cuts the page in SQL (LIMIT/OFFSET) and counts separately; the page equals the unpaged slice', async () => {
    const { deps, list, bookLibrary, user } = await setup()
    const root = await user('root')
    const sorted = opts({ sortBy: 'media.metadata.title' })
    const all = await list.getByFilterAndSort(bookLibrary, root, sorted)
    const spy = spyOn(deps.sqlite, 'prepare')
    let page: Awaited<ReturnType<typeof list.getByFilterAndSort>>
    let statements: string[]
    try {
      page = await list.getByFilterAndSort(bookLibrary, root, { ...sorted, limit: 1, offset: 1 })
      statements = spy.mock.calls.map((c) => String(c[0]))
    } finally {
      spy.mockRestore()
    }
    expect(statements.some((s) => / from "books" inner join/.test(s) && / limit \? offset \?/.test(s))).toBe(true)
    expect(statements.some((s) => /count\(distinct/.test(s))).toBe(true)
    expect(page.libraryItems).toEqual(all.libraryItems.slice(1, 2))
    expect(page.count).toBe(all.count)
  })

  test('limit 0 (or none) returns everything, with and without an offset (legacy `limit || null`)', async () => {
    const { list, bookLibrary, user } = await setup()
    const root = await user('root')
    expect((await list.getByFilterAndSort(bookLibrary, root, opts({ limit: 0 }))).libraryItems).toHaveLength(3)
    const rest = await list.getByFilterAndSort(bookLibrary, root, opts({ limit: 0, offset: 1, sortBy: 'media.metadata.title' }))
    expect([rest.libraryItems.length, rest.count]).toEqual([2, 3])
  })

  test('sorts: title (NOCASE), addedAt, size, duration, publishedYear and progress, ascending and descending', async () => {
    const { deps, list, bookLibrary, user, titles } = await setup()
    const sortedTitles = async (sortBy: string, sortDesc: boolean, as = 'user') => titles(await list.getByFilterAndSort(bookLibrary, await user(as), opts({ sortBy, sortDesc })))
    expect(await sortedTitles('media.metadata.title', false)).toEqual(['Book 1', 'Book Solo', 'Ebook Only'])
    expect(await sortedTitles('media.metadata.title', true)).toEqual(['Ebook Only', 'Book Solo', 'Book 1'])
    expect(await sortedTitles('addedAt', false)).toEqual(['Book Solo', 'Ebook Only', 'Book 1'])
    expect(await sortedTitles('size', false)).toEqual(['Ebook Only', 'Book Solo', 'Book 1'])
    expect(await sortedTitles('media.duration', true)).toEqual(['Book 1', 'Book Solo', 'Ebook Only'])
    // NULL sorts first, then CAST('' AS INTEGER) = 0, then 2020.
    expect(await sortedTitles('media.metadata.publishedYear', false)).toEqual(['Ebook Only', 'Book 1', 'Book Solo'])
    // Author One (Book 1), Author Three (Ebook Only), Author Two (Book Solo).
    expect(await sortedTitles('media.metadata.authorName', false)).toEqual(['Book 1', 'Ebook Only', 'Book Solo'])
    // progress: the user's own mediaProgresses.updatedAt, NULLS LAST in either direction.
    const progress = await deps.db.select().from(mediaProgresses).where(eq(mediaProgresses.userId, (await user('user')).id))
    expect(progress.length).toBeGreaterThan(0)
    const asc = await sortedTitles('progress', false)
    const desc = await sortedTitles('progress', true)
    expect(asc.at(-1)).toBe('Ebook Only')
    expect(desc.at(-1)).toBe('Ebook Only')
    expect(asc.slice(0, 2).reverse()).toEqual(desc.slice(0, 2))
  })

  test('an unknown sortBy or sortDesc without sortBy orders by libraryItems row order only', async () => {
    const { deps, list, bookLibrary, user } = await setup()
    const root = await user('root')
    expect(await orderByOf(deps, () => list.getByFilterAndSort(bookLibrary, root, opts({ sortBy: 'nope' })))).toEqual([' order by "libraryItems".rowid asc'])
    expect(await orderByOf(deps, () => list.getByFilterAndSort(bookLibrary, root, opts({ sortDesc: true })))).toEqual([' order by "libraryItems".rowid asc'])
  })

  test("ORDER BY is legacy's literal for each sort, with its secondary keys", async () => {
    const { deps, list, bookLibrary, user } = await setup()
    const root = await user('root')
    const orderFor = async (o: Partial<ItemListOptions>) => (await orderByOf(deps, () => list.getByFilterAndSort(bookLibrary, root, opts(o))))[0]
    expect(await orderFor({ sortBy: 'media.metadata.title' })).toBe(' order by "libraryItems"."title" COLLATE NOCASE asc, "libraryItems".rowid asc')
    expect(await orderFor({ sortBy: 'media.metadata.title', sortDesc: true })).toBe(' order by "libraryItems"."title" COLLATE NOCASE desc, "libraryItems".rowid desc')
    expect(await orderFor({ sortBy: 'media.metadata.authorName' })).toBe(' order by "libraryItems"."authorNamesFirstLast" COLLATE NOCASE asc, "libraryItems"."title" COLLATE NOCASE asc, "libraryItems".rowid asc')
    expect(await orderFor({ sortBy: 'media.metadata.authorNameLF', sortDesc: true })).toBe(' order by "libraryItems"."authorNamesLastFirst" COLLATE NOCASE desc, "libraryItems"."title" COLLATE NOCASE desc, "libraryItems".rowid desc')
    expect(await orderFor({ sortBy: 'media.metadata.publishedYear' })).toBe(' order by CAST("books"."publishedYear" AS INTEGER) asc, "libraryItems".rowid asc')
    expect(await orderFor({ sortBy: 'media.duration', sortDesc: true })).toBe(' order by "books"."duration" desc, "libraryItems".rowid asc')
    expect(await orderFor({ sortBy: 'size' })).toBe(' order by "libraryItems"."size" asc, "libraryItems".rowid asc')
    expect(await orderFor({ sortBy: 'birthtimeMs' })).toBe(' order by "libraryItems"."birthtime" asc, "libraryItems".rowid asc')
    expect(await orderFor({ sortBy: 'mtimeMs', sortDesc: true })).toBe(' order by "libraryItems"."mtime" desc, "libraryItems".rowid asc')
    expect(await orderFor({ sortBy: 'progress', sortDesc: true })).toBe(' order by "mediaProgresses"."updatedAt" desc NULLS LAST, "libraryItems".rowid asc')
    expect(await orderFor({ sortBy: 'random' })).toBe(' order by RANDOM()')
  })

  test('sortingIgnorePrefix sorts by titleIgnorePrefix', async () => {
    const { deps, list, bookLibrary, user } = await setup()
    deps.settings.serverSettings.sortingIgnorePrefix = true
    const root = await user('root')
    expect((await orderByOf(deps, () => list.getByFilterAndSort(bookLibrary, root, opts({ sortBy: 'media.metadata.title' }))))[0]).toBe(' order by "libraryItems"."titleIgnorePrefix" COLLATE NOCASE asc, "libraryItems".rowid asc')
  })

  test('filters: genres, tags, narrators, languages, publishers, decades, tracks, ebooks, explicit, abridged, issues', async () => {
    const { deps, list, bookLibrary, user, titles } = await setup()
    const root = await user('root')
    const by = async (filterBy: string) => titles(await list.getByFilterAndSort(bookLibrary, root, opts({ filterBy })))
    expect(await by(`genres.${enc('Fiction')}`)).toHaveLength(2)
    expect(await by(`genres.${enc('Mystery')}`)).toEqual(['Book Solo'])
    expect(await by(`tags.${enc('adult')}`)).toEqual(['Book 1'])
    expect(await by(`narrators.${enc('Narrator Two')}`)).toEqual(['Book 1'])
    expect(await by(`languages.${enc('English')}`)).toEqual(['Book Solo'])
    expect(await by(`publishers.${enc('Fixture Press')}`)).toEqual(['Book Solo'])
    expect(await by(`publishedDecades.${enc('2020')}`)).toEqual(['Book Solo'])
    expect(await by(`publishedDecades.${enc('2010')}`)).toEqual([])
    expect(await by(`tracks.${enc('none')}`)).toEqual(['Ebook Only'])
    expect((await by(`tracks.${enc('multi')}`)).sort()).toEqual(['Book 1'])
    expect(await by(`tracks.${enc('single')}`)).toEqual(['Book Solo'])
    expect(await by(`ebooks.${enc('ebook')}`)).toEqual(['Ebook Only'])
    expect((await by(`ebooks.${enc('no-ebook')}`)).sort()).toEqual(['Book 1', 'Book Solo'])
    expect(await by('explicit')).toEqual(['Book Solo'])
    expect(await by('abridged')).toEqual([])
    expect(await by('issues')).toEqual([])
    await deps.db.update(libraryItems).set({ isMissing: true }).where(eq(libraryItems.id, fixtureItemIds().ebook))
    expect(await by('issues')).toEqual(['Ebook Only'])
  })

  test('a filter value is bound, never interpolated', async () => {
    const { list, bookLibrary, user, titles } = await setup()
    const result = await list.getByFilterAndSort(bookLibrary, await user('root'), opts({ filterBy: `genres.${enc(`x' OR '1'='1`)}` }))
    expect(titles(result)).toEqual([])
  })

  test('missing.*: a null or empty column, empty JSON array, no authors, no series', async () => {
    const { deps, list, bookLibrary, user, titles } = await setup()
    const root = await user('root')
    const by = async (v: string) => titles(await list.getByFilterAndSort(bookLibrary, root, opts({ filterBy: `missing.${enc(v)}`, sortBy: 'media.metadata.title' })))
    expect(await by('series')).toEqual(['Book Solo', 'Ebook Only'])
    expect(await by('authors')).toEqual([])
    expect(await by('publisher')).toEqual(['Book 1', 'Ebook Only'])
    expect(await by('genres')).toEqual(['Ebook Only'])
    // A book whose only author link is removed is missing authors.
    await deps.sqlite.run("DELETE FROM bookAuthors WHERE bookId = (SELECT mediaId FROM libraryItems WHERE title = 'Ebook Only')")
    expect(await by('authors')).toEqual(['Ebook Only'])
  })

  test('series.no-series and series.<id>', async () => {
    const { list, bookLibrary, seriesA, user, titles } = await setup()
    const root = await user('root')
    expect(titles(await list.getByFilterAndSort(bookLibrary, root, opts({ filterBy: `series.${enc('no-series')}`, sortBy: 'media.metadata.title' })))).toEqual(['Book Solo', 'Ebook Only'])
    const inSeries = await list.getByFilterAndSort(bookLibrary, root, opts({ filterBy: `series.${enc(seriesA.id)}` }))
    expect(titles(inSeries)).toEqual(['Book 1'])
    expect((inSeries.libraryItems[0] as { media: { metadata: { series: unknown } } }).media.metadata.series).toEqual({ id: seriesA.id, name: 'Series A', sequence: '1' })
  })

  test('progress filters read the requesting user’s own progress rows', async () => {
    const { list, bookLibrary, user, titles } = await setup()
    const by = async (as: string, v: string) => titles(await list.getByFilterAndSort(bookLibrary, await user(as), opts({ filterBy: `progress.${enc(v)}`, sortBy: 'media.metadata.title' })))
    expect(await by('user', 'finished')).toEqual(['Book Solo'])
    expect(await by('user', 'in-progress')).toEqual(['Book 1'])
    expect(await by('user', 'not-started')).toEqual(['Ebook Only'])
    expect(await by('user', 'not-finished')).toEqual(['Book 1', 'Ebook Only'])
    expect(await by('root', 'finished')).toEqual([])
    expect(await by('root', 'not-started')).toEqual(['Book 1', 'Book Solo', 'Ebook Only'])
  })

  // Upstream #5525: legacy looks at the audio position only.
  test('progress.not-started leaves out an ebook that is being read, for items and series', async () => {
    const { deps, ids, list, bookLibrary, seriesA, user, titles } = await setup()
    const reader = await user('root')
    const mediaId = (await deps.libraryItems.getExpandedById(ids.ebook))!.mediaId!
    const now = new Date()
    await deps.db.insert(mediaProgresses).values({ id: 'mp-ebook', mediaItemId: mediaId, mediaItemType: 'book', userId: reader.id, currentTime: 0, ebookProgress: 0.4, isFinished: false, createdAt: now, updatedAt: now })
    await deps.db.update(bookSeries).set({ bookId: mediaId }).where(eq(bookSeries.seriesId, seriesA.id))
    const by = async (v: string) => titles(await list.getByFilterAndSort(bookLibrary, reader, opts({ filterBy: `progress.${enc(v)}`, sortBy: 'media.metadata.title' })))
    const seriesBy = async (v: string) => (await getFilteredSeries(deps.db, bookLibrary, reader, `progress.${enc(v)}`, undefined, false, [], 10, 0, { sortingIgnorePrefix: false })).count
    expect(await by('in-progress')).toEqual(['Ebook Only'])
    expect(await by('not-started')).toEqual(['Book 1', 'Book Solo'])
    expect([await seriesBy('in-progress'), await seriesBy('not-started')]).toEqual([1, 0])
    await deps.db.update(mediaProgresses).set({ ebookProgress: 0 }).where(eq(mediaProgresses.id, 'mp-ebook'))
    expect(await by('not-started')).toEqual(['Book 1', 'Book Solo', 'Ebook Only'])
    expect(await seriesBy('not-started')).toBe(1)
  })

  test('the authors filter keeps S6’s behaviour', async () => {
    const { deps, list, bookLibrary, user, titles } = await setup()
    const authorTwo = (await deps.db.select().from(authors).where(eq(authors.name, 'Author Two')))[0]!
    const by = async (as: string) => titles(await list.getByFilterAndSort(bookLibrary, await user(as), opts({ filterBy: `authors.${enc(authorTwo.id)}` })))
    expect(await by('root')).toEqual(['Book Solo'])
    expect(await by('tagged')).toEqual([]) // Book Solo is explicit
  })

  test('feed-open: only items with an open RSS feed, each with its minified rssFeed; include=rssfeed adds it to the rest', async () => {
    const { list, bookLibrary, user } = await setup()
    const root = await user('root')
    const open = await list.getByFilterAndSort(bookLibrary, root, opts({ filterBy: 'feed-open' }))
    expect(open.count).toBe(1)
    expect(Object.keys((open.libraryItems[0] as { rssFeed: object }).rssFeed)).toEqual(['id', 'entityType', 'entityId', 'feedUrl', 'meta'])
    const all = await list.getByFilterAndSort(bookLibrary, root, opts({ include: ['rssfeed'] }))
    expect((all.libraryItems as Array<{ rssFeed?: unknown }>).filter((i) => i.rssFeed)).toHaveLength(1)
    expect(((await list.getByFilterAndSort(bookLibrary, root, opts())).libraryItems as Array<{ rssFeed?: unknown }>).some((i) => i.rssFeed)).toBe(false)
  })

  test('share-open and include=share (admins only): the open share of the item', async () => {
    const { list, bookLibrary, user, ids } = await setup()
    const open = await list.getByFilterAndSort(bookLibrary, await user('root'), opts({ filterBy: 'share-open' }))
    expect(open.count).toBe(1)
    const withShare = async (as: string) => ((await list.getByFilterAndSort(bookLibrary, await user(as), opts({ include: ['share'] }))).libraryItems as Array<{ id: string; mediaItemShare?: { slug: string } }>).find((i) => i.id === ids.book1)!.mediaItemShare
    expect((await withShare('root'))?.slug).toBe('fixture-share')
    expect(await withShare('user')).toBeUndefined()
  })
})

describe('LibraryItemListService.getByFilterAndSort: collapseseries', () => {
  async function twoBooksInSeriesA() {
    const s = await setup()
    const ebook = (await s.deps.libraryItems.getExpandedById(s.ids.ebook))!
    await s.deps.db.insert(bookSeries).values({ id: 'bs-ebook', sequence: '2', createdAt: new Date(), bookId: ebook.mediaId!, seriesId: s.seriesA.id })
    return { ...s, ebook }
  }

  test('books of one series collapse into the first by sequence, with the series card details', async () => {
    const { list, bookLibrary, seriesA, ids, user, titles } = await twoBooksInSeriesA()
    const result = await list.getByFilterAndSort(bookLibrary, await user('root'), opts({ collapseseries: true, sortBy: 'media.metadata.title' }))
    // Series A displays instead of its first book (Book 1, sequence 1); Ebook Only (sequence 2) is excluded. Sorted by the series name.
    expect(titles(result)).toEqual(['Book Solo', 'Book 1'])
    expect(result.count).toBe(2)
    const collapsed = (result.libraryItems[1] as { id: string; collapsedSeries: unknown }).collapsedSeries
    expect(Object.keys(collapsed as object)).toEqual(['id', 'name', 'nameIgnorePrefix', 'sequence', 'numBooks', 'libraryItemIds'])
    expect(collapsed).toEqual({ id: seriesA.id, name: 'Series A', nameIgnorePrefix: 'Series A', sequence: '1', numBooks: 2, libraryItemIds: [ids.book1, ids.ebook] })
    expect('collapsedSeries' in (result.libraryItems[0] as object)).toBe(false)
  })

  test('sorting by title while collapsed uses the series name (display_title)', async () => {
    const { deps, list, bookLibrary, user, titles } = await twoBooksInSeriesA()
    const root = await user('root')
    // "Series A" sorts after "Book Solo" although the first book's own title ("Book 1") sorts before it.
    expect(titles(await list.getByFilterAndSort(bookLibrary, root, opts({ collapseseries: true, sortBy: 'media.metadata.title' })))).toEqual(['Book Solo', 'Book 1'])
    await deps.db.update(series).set({ name: 'Aaa' })
    expect(titles(await list.getByFilterAndSort(bookLibrary, root, opts({ collapseseries: true, sortBy: 'media.metadata.title' })))).toEqual(['Book 1', 'Book Solo'])
    expect((await orderByOf(deps, () => list.getByFilterAndSort(bookLibrary, root, opts({ collapseseries: true, sortBy: 'media.metadata.title' }))))[0]).toBe(' order by display_title COLLATE NOCASE asc, "libraryItems".rowid asc')
  })

  test('a series with one book still collapses (hideSingleBookSeries is not applied here); no series: unchanged', async () => {
    const { list, bookLibrary, user, titles } = await setup()
    const result = await list.getByFilterAndSort(bookLibrary, await user('root'), opts({ collapseseries: true, sortBy: 'media.metadata.title' }))
    expect(titles(result)).toEqual(['Book Solo', 'Ebook Only', 'Book 1'])
    expect((result.libraryItems[2] as { collapsedSeries: { numBooks: number } }).collapsedSeries.numBooks).toBe(1)
  })

  test('the series filter never collapses (legacy sets collapseseries false)', async () => {
    const { list, bookLibrary, seriesA, user } = await twoBooksInSeriesA()
    const result = await list.getByFilterAndSort(bookLibrary, await user('root'), opts({ collapseseries: true, filterBy: `series.${enc(seriesA.id)}` }))
    expect((result.libraryItems as Array<object>).some((i) => 'collapsedSeries' in i)).toBe(false)
  })
})

describe('LibraryItemListService.handleCollapseSubseries (legacy libraryHelpers.handleCollapseSubseries)', () => {
  test('an unknown series: no results, total 0', async () => {
    const { list, bookLibrary, user } = await setup()
    expect(await list.handleCollapseSubseries(opts({ sortBy: 'nope' }), 0, '00000000-0000-4000-8000-000000000000', await user('root'), bookLibrary)).toEqual({ results: [], total: 0, sortBy: undefined })
  })

  test('the series’ books in sequence order, each with media.metadata.series', async () => {
    const { deps, list, bookLibrary, seriesA, ids, user, titles } = await setup()
    const ebook = (await deps.libraryItems.getExpandedById(ids.ebook))!
    await deps.db.insert(bookSeries).values({ id: 'bs-ebook', sequence: '10', createdAt: new Date(), bookId: ebook.mediaId!, seriesId: seriesA.id })
    const solo = (await deps.libraryItems.getExpandedById(ids.solo))!
    await deps.db.insert(bookSeries).values({ id: 'bs-solo', sequence: '2', createdAt: new Date(), bookId: solo.mediaId!, seriesId: seriesA.id })
    const { results, total } = await list.handleCollapseSubseries(opts(), 0, seriesA.id, await user('root'), bookLibrary)
    expect(total).toBe(3)
    expect(titles({ libraryItems: results })).toEqual(['Book 1', 'Book Solo', 'Ebook Only'])
    expect((results[1] as { media: { metadata: { series: unknown } } }).media.metadata.series).toEqual({ id: seriesA.id, name: 'Series A', sequence: '2' })
    const desc = await list.handleCollapseSubseries(opts({ sortDesc: true }), 0, seriesA.id, await user('root'), bookLibrary)
    expect(titles({ libraryItems: desc.results })).toEqual(['Ebook Only', 'Book Solo', 'Book 1'])
  })

  test('a sub-series collapses into its first book with seriesSequenceList as ranges', async () => {
    const { deps, list, bookLibrary, seriesA, ids, user } = await setup()
    // Sub-series B holds Book Solo and Ebook Only; the filtered series A holds all three with sequences 1, 2, 3.
    const now = new Date()
    await deps.db.insert(series).values({ id: 'series-b', name: 'Series B', nameIgnorePrefix: 'Series B', createdAt: now, updatedAt: now, libraryId: seriesA.libraryId })
    const solo = (await deps.libraryItems.getExpandedById(ids.solo))!
    const ebook = (await deps.libraryItems.getExpandedById(ids.ebook))!
    await deps.db.insert(bookSeries).values([
      { id: 'a-solo', sequence: '2', createdAt: now, bookId: solo.mediaId!, seriesId: seriesA.id },
      { id: 'a-ebook', sequence: '3', createdAt: now, bookId: ebook.mediaId!, seriesId: seriesA.id },
      { id: 'b-solo', sequence: '1', createdAt: now, bookId: solo.mediaId!, seriesId: 'series-b' },
      { id: 'b-ebook', sequence: '2', createdAt: now, bookId: ebook.mediaId!, seriesId: 'series-b' }
    ])
    const { results, total } = await list.handleCollapseSubseries(opts(), 0, seriesA.id, await user('root'), bookLibrary)
    expect(total).toBe(2)
    const collapsed = (results as Array<{ id: string; collapsedSeries?: unknown }>).find((r) => r.collapsedSeries)!
    expect(collapsed.id).toBe(ids.solo)
    expect(collapsed.collapsedSeries).toEqual({ id: 'series-b', name: 'Series B', nameIgnorePrefix: 'Series B', libraryItemIds: [ids.solo, ids.ebook], numBooks: 2, seriesSequenceList: '2-3' })
  })

  // Upstream #5008: legacy databases hold blank sequences.
  test.each(['', ' ', null])('a stored blank sequence (%j) comes last, in the series and when its sub-series picks a first book', async (blank) => {
    const { deps, list, bookLibrary, seriesA, ids, user, titles } = await setup()
    const now = new Date()
    const mediaId = async (id: string) => (await deps.libraryItems.getExpandedById(id))!.mediaId!
    const [solo, ebook] = [await mediaId(ids.solo), await mediaId(ids.ebook)]
    await deps.db.insert(bookSeries).values([
      { id: 'a-solo', sequence: blank, createdAt: now, bookId: solo, seriesId: seriesA.id },
      { id: 'a-ebook', sequence: '2', createdAt: now, bookId: ebook, seriesId: seriesA.id }
    ])
    const root = await user('root')
    expect(titles({ libraryItems: (await list.handleCollapseSubseries(opts(), 0, seriesA.id, root, bookLibrary)).results })).toEqual(['Book 1', 'Ebook Only', 'Book Solo'])

    await deps.db.insert(series).values({ id: 'series-b', name: 'Series B', nameIgnorePrefix: 'Series B', createdAt: now, updatedAt: now, libraryId: seriesA.libraryId })
    await deps.db.insert(bookSeries).values([
      { id: 'b-solo', sequence: blank, createdAt: now, bookId: solo, seriesId: 'series-b' },
      { id: 'b-ebook', sequence: '1', createdAt: now, bookId: ebook, seriesId: 'series-b' }
    ])
    const { results } = await list.handleCollapseSubseries(opts(), 0, seriesA.id, root, bookLibrary)
    const collapsed = (results as Array<{ id: string; collapsedSeries?: unknown }>).find((r) => r.collapsedSeries)!
    expect(collapsed.id).toBe(ids.ebook)
    expect(collapsed.collapsedSeries).toMatchObject({ libraryItemIds: [ids.ebook, ids.solo], seriesSequenceList: '2' })
  })

  test('a user who may not see a book never gets it', async () => {
    const { list, bookLibrary, seriesA, user } = await setup()
    expect(await list.handleCollapseSubseries(opts(), 0, seriesA.id, await user('tagged'), bookLibrary)).toEqual({ results: [], total: 0, sortBy: undefined })
  })

  test('an invalid sortBy is dropped (and logged) before sorting', async () => {
    const { list, bookLibrary, seriesA, user } = await setup()
    const result = await list.handleCollapseSubseries(opts({ sortBy: 'nope' }), 0, seriesA.id, await user('root'), bookLibrary)
    expect(result.sortBy).toBeUndefined()
  })
})

describe('LibraryItemListService.getByFilterAndSort: podcasts', () => {
  test('the podcast item: minified JSON with numEpisodes from the column, size from the item', async () => {
    const { list, podcastLibrary, user } = await setup()
    const result = await list.getByFilterAndSort(podcastLibrary, await user('root'), opts())
    expect(result.count).toBe(1)
    const item = result.libraryItems[0] as { media: { numEpisodes: number; size: number }; size: number }
    expect([item.media.numEpisodes, item.media.size, item.size]).toEqual([2, 12940, 12940])
  })

  test('a podcast without files has size 0, as legacy answers, not a missing key', async () => {
    const { deps, list, podcastLibrary, user } = await setup()
    await deps.db.update(libraryItems).set({ size: 0 }).where(eq(libraryItems.libraryId, podcastLibrary.id))
    const result = await list.getByFilterAndSort(podcastLibrary, await user('root'), opts())
    expect((result.libraryItems[0] as { media: { size?: number } }).media.size).toBe(0)
  })

  test('a page request cuts the page in SQL and counts separately', async () => {
    const { deps, list, podcastLibrary, user } = await setup()
    const root = await user('root')
    const spy = spyOn(deps.sqlite, 'prepare')
    let page: Awaited<ReturnType<typeof list.getByFilterAndSort>>
    let statements: string[]
    try {
      page = await list.getByFilterAndSort(podcastLibrary, root, opts({ limit: 5, offset: 0 }))
      statements = spy.mock.calls.map((c) => String(c[0]))
    } finally {
      spy.mockRestore()
    }
    expect(statements.some((s) => / from "podcasts" inner join/.test(s) && / limit \?$/.test(s))).toBe(true)
    expect(statements.some((s) => /count\(distinct/.test(s))).toBe(true)
    expect([page.libraryItems.length, page.count]).toEqual([1, 1])
  })

  test('include=numepisodesincomplete counts the user’s finished episodes; omitted at 0', async () => {
    const { deps, list, podcastLibrary, ids, user } = await setup()
    const root = await user('root')
    const incomplete = async (as = root) => (await list.getByFilterAndSort(podcastLibrary, as, opts({ include: ['numepisodesincomplete'] }))).libraryItems[0] as { numEpisodesIncomplete?: number }
    expect((await incomplete()).numEpisodesIncomplete).toBe(2)
    const podcastId = (await deps.db.select().from(libraryItems).where(eq(libraryItems.id, ids.podcast)))[0]!.mediaId!
    const finished = (await deps.db.select().from(mediaProgresses).where(eq(mediaProgresses.podcastId, podcastId)))
    expect(finished.length).toBeGreaterThan(0)
    const userRow = await user('user')
    expect((await incomplete(userRow)).numEpisodesIncomplete).toBe(1) // the fixture's `user` finished one episode
    const open = (await deps.sqlite.query<{ id: string }, [string, string]>('SELECT id FROM podcastEpisodes WHERE podcastId = ? AND id NOT IN (SELECT mediaItemId FROM mediaProgresses WHERE userId = ?)').all(podcastId, userRow.id))[0]!
    const now = new Date()
    await deps.db.insert(mediaProgresses).values({ id: 'mp-extra', mediaItemId: open.id, mediaItemType: 'podcastEpisode', podcastId, isFinished: true, currentTime: 1, createdAt: now, updatedAt: now, userId: userRow.id })
    // Both finished: nothing left, and legacy omits a zero.
    expect('numEpisodesIncomplete' in (await incomplete(userRow))).toBe(false)
  })

  test('sorts and ORDER BY literals', async () => {
    const { deps, list, podcastLibrary, user } = await setup()
    const root = await user('root')
    const orderFor = async (o: Partial<ItemListOptions>) => (await orderByOf(deps, () => list.getByFilterAndSort(podcastLibrary, root, opts(o))))[0]
    expect(await orderFor({ sortBy: 'media.metadata.title' })).toBe(' order by "libraryItems"."title" COLLATE NOCASE asc, "libraryItems".rowid asc')
    expect(await orderFor({ sortBy: 'media.metadata.author', sortDesc: true })).toBe(' order by "podcasts"."author" COLLATE NOCASE DESC NULLS FIRST, "libraryItems".rowid asc')
    expect(await orderFor({ sortBy: 'media.metadata.author' })).toBe(' order by "podcasts"."author" COLLATE NOCASE ASC NULLS LAST, "libraryItems".rowid asc')
    expect(await orderFor({ sortBy: 'media.numTracks' })).toBe(' order by "podcasts"."numEpisodes" asc, "libraryItems".rowid asc')
    expect(await orderFor({ sortBy: 'addedAt', sortDesc: true })).toBe(' order by "libraryItems"."createdAt" desc, "libraryItems".rowid desc')
    // Not a podcast sort: no ORDER BY.
    expect(await orderFor({ sortBy: 'progress' })).toBe(' order by "libraryItems".rowid asc')
    expect(await orderFor({ sortBy: 'media.duration' })).toBe(' order by "libraryItems".rowid asc')
  })

  test('filters: genres, tags, languages, explicit; the book-only groups select everything', async () => {
    const { list, podcastLibrary, user } = await setup()
    const root = await user('root')
    const count = async (filterBy: string) => (await list.getByFilterAndSort(podcastLibrary, root, opts({ filterBy }))).count
    expect(await count(`genres.${enc('Fiction')}`)).toBe(0)
    expect(await count(`tags.${enc('x')}`)).toBe(0)
    expect(await count('explicit')).toBe(0)
    expect(await count(`narrators.${enc('x')}`)).toBe(1)
    expect(await count('abridged')).toBe(1)
    expect(await count('feed-open')).toBe(0)
    expect(await count('issues')).toBe(0)
  })

  test('permissions: tagged (no explicit content, tag adult blocked) still sees the plain podcast', async () => {
    const { list, podcastLibrary, user } = await setup()
    expect((await list.getByFilterAndSort(podcastLibrary, await user('tagged'), opts())).count).toBe(1)
  })
})
