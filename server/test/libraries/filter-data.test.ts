import { describe, expect, test } from 'bun:test'
import { eq } from 'drizzle-orm'
import { books, libraryItems } from '../../src/db/schema'
import { LibraryStatsService } from '../../src/services/libraries/stats'
import { makeApp, useTempDir } from '../auth/helpers'
import { fixtureItemIds, fixtureUser } from '../helpers/fixture-items'

useTempDir()

const MIN = 60 * 1000

async function setup() {
  const { deps } = await makeApp()
  const stats = new LibraryStatsService({ db: deps.db, filterData: deps.filterData, supportsUnaccent: false })
  const bookLibrary = (await deps.libraries.getAllWithFolders()).find((l) => l.mediaType === 'book')!
  const podcastLibrary = (await deps.libraries.getAllWithFolders()).find((l) => l.mediaType === 'podcast')!
  return { deps, stats, bookLibrary, podcastLibrary, ids: fixtureItemIds() }
}

describe('getFilterData (legacy libraryFilters.getFilterData)', () => {
  test('book library: sorted lists, decades, counts, keys in legacy order', async () => {
    const { stats, bookLibrary } = await setup()
    const data = await stats.getFilterData('book', bookLibrary.id)
    expect(Object.keys(data)).toEqual(['authors', 'genres', 'tags', 'series', 'narrators', 'languages', 'publishers', 'publishedDecades', 'bookCount', 'authorCount', 'seriesCount', 'podcastCount', 'numIssues', 'loadedAt'])
    expect(data.authors.map((a) => a.name)).toEqual(['Author One', 'Author Three', 'Author Two'])
    expect([data.genres, data.tags, data.narrators, data.languages, data.publishers, data.publishedDecades]).toEqual([['Fiction', 'Mystery'], ['adult'], ['Narrator One', 'Narrator Two'], ['en', 'English'], ['Fixture Press'], ['2020']])
    expect([data.bookCount, data.authorCount, data.seriesCount, data.podcastCount, data.numIssues]).toEqual([3, 3, 1, 0, 0])
  })

  test('natural sort and decade rules: numbers compare as numbers; years outside 1..2999 add no decade; a series without a name is "No Title"', async () => {
    const { deps, stats, bookLibrary, ids } = await setup()
    const mediaId = (await deps.libraryItems.getExpandedById(ids.book1))!.mediaId!
    await deps.db.update(books).set({ publishedYear: '1999', genres: ['Fiction', 'Genre 10', 'Genre 9'] }).where(eq(books.id, mediaId))
    await deps.db.update(books).set({ publishedYear: '3000' }).where(eq(books.title, 'Ebook Only'))
    deps.sqlite.run("UPDATE series SET name = NULL")
    const data = await stats.getFilterData('book', bookLibrary.id)
    expect(data.genres).toEqual(['Fiction', 'Genre 9', 'Genre 10', 'Mystery'])
    expect(data.publishedDecades).toEqual(['1990', '2020'])
    expect(data.series.map((s) => s.name)).toEqual(['No Title'])
  })

  test('podcast library: tags, genres and languages only; the podcast count', async () => {
    const { stats, podcastLibrary } = await setup()
    const data = await stats.getFilterData('podcast', podcastLibrary.id)
    expect([data.podcastCount, data.bookCount, data.authors, data.narrators]).toEqual([1, 0, [], []])
  })

  test('within 30 minutes the cached object itself comes back, mutators included', async () => {
    const { deps, stats, bookLibrary } = await setup()
    const first = await stats.getFilterData('book', bookLibrary.id)
    deps.filterData.addTagsToFilterData(bookLibrary.id, ['new-tag'])
    deps.sqlite.run("UPDATE books SET genres = '[\"Changed\"]'")
    const second = await stats.getFilterData('book', bookLibrary.id)
    expect(second).toBe(first)
    expect(second.tags).toContain('new-tag')
    expect(second.genres).toEqual(['Fiction', 'Mystery'])
  })

  test('expired and nothing changed: the same object, only loadedAt moves', async () => {
    const { stats, bookLibrary } = await setup()
    const first = await stats.getFilterData('book', bookLibrary.id)
    first.loadedAt = Date.now() - 31 * MIN
    const before = first.loadedAt
    const second = await stats.getFilterData('book', bookLibrary.id)
    expect(second).toBe(first)
    expect(second.loadedAt).toBeGreaterThan(before)
  })

  test('expired and a book changed since loadedAt: rebuilt (a new object), then cached again', async () => {
    const { deps, stats, bookLibrary } = await setup()
    const first = await stats.getFilterData('book', bookLibrary.id)
    first.loadedAt = Date.now() - 31 * MIN
    const later = new Date(Date.now() - 1 * MIN)
    // Both the book and its item need an updatedAt after loadedAt (legacy joins them).
    deps.sqlite.run("UPDATE books SET genres = '[\"Changed\"]'")
    await deps.db.update(books).set({ updatedAt: later })
    await deps.db.update(libraryItems).set({ updatedAt: later })
    const second = await stats.getFilterData('book', bookLibrary.id)
    expect(second).not.toBe(first)
    expect(second.genres).toEqual(['Changed'])
    expect(await stats.getFilterData('book', bookLibrary.id)).toBe(second)
  })

  test('expired, only the book row changed (the item did not): legacy sees no change and keeps the cache', async () => {
    const { deps, stats, bookLibrary } = await setup()
    const first = await stats.getFilterData('book', bookLibrary.id)
    first.loadedAt = Date.now() - 31 * MIN
    await deps.db.update(books).set({ updatedAt: new Date() })
    expect(await stats.getFilterData('book', bookLibrary.id)).toBe(first)
  })

  test('expired and the book count differs: rebuilt even though no updatedAt moved', async () => {
    const { deps, stats, bookLibrary, ids } = await setup()
    const first = await stats.getFilterData('book', bookLibrary.id)
    first.loadedAt = Date.now() - 31 * MIN
    deps.sqlite.run('PRAGMA foreign_keys = OFF')
    await deps.db.delete(libraryItems).where(eq(libraryItems.id, ids.ebook))
    const second = await stats.getFilterData('book', bookLibrary.id)
    expect(second).not.toBe(first)
    expect(second.bookCount).toBe(2)
  })

  test('numIssues counts missing or invalid items', async () => {
    const { deps, stats, bookLibrary, ids } = await setup()
    await deps.db.update(libraryItems).set({ isInvalid: true }).where(eq(libraryItems.id, ids.solo))
    expect((await stats.getFilterData('book', bookLibrary.id)).numIssues).toBe(1)
  })
})

describe('LibraryStatsService.search / getStats', () => {
  test('without the unaccent extension a query matches by LIKE only, case-insensitively', async () => {
    const { deps, stats, bookLibrary } = await setup()
    const root = await fixtureUser(deps, 'root')
    const result = (await stats.search(bookLibrary, root, 'BOOK 1', 12)) as { book: Array<{ libraryItem: { media: { metadata: { title: string } } } }> }
    expect(result.book.map((b) => b.libraryItem.media.metadata.title)).toEqual(['Book 1'])
    expect(Object.keys(result)).toEqual(['book', 'narrators', 'tags', 'genres', 'series', 'authors'])
  })

  test('a user restricted by tag gets no blocked book, series, tag, genre, narrator or author from search (P2-R21)', async () => {
    const { deps, stats, bookLibrary } = await setup()
    const tagged = await fixtureUser(deps, 'tagged')
    const search = async (q: string) => (await stats.search(bookLibrary, tagged, q, 12)) as { series: unknown[]; book: unknown[]; tags: unknown[]; genres: unknown[]; narrators: unknown[]; authors: unknown[] }
    const series = await search('Series')
    expect([series.series, series.book]).toEqual([[], []]) // Series A holds only Book 1
    expect((await search('adult')).tags).toEqual([]) // the tag exists only on blocked books
    const root = await fixtureUser(deps, 'root')
    expect(((await stats.search(bookLibrary, root, 'adult', 12)) as { tags: unknown[] }).tags).not.toEqual([])
    // Every facet a blocked book contributes to is gone for tagged and present for root.
    const everything = async (user: typeof tagged) => (await stats.search(bookLibrary, user, 'e', 50)) as { narrators: unknown[]; genres: unknown[]; authors: Array<{ numBooks: number }> }
    const [t, r] = [await everything(tagged), await everything(root)]
    expect(r.narrators.length).toBeGreaterThan(t.narrators.length)
    expect(r.authors.length).toBeGreaterThan(t.authors.length)
    for (const author of t.authors) expect(author.numBooks).toBeGreaterThan(0)
  })

  test('book search genres facet holds no genre only blocked books carry (P2-R21)', async () => {
    const { deps, stats, bookLibrary } = await setup()
    const genres = async (username: string, q: string) => ((await stats.search(bookLibrary, await fixtureUser(deps, username), q, 12)) as { genres: Array<{ name: string }> }).genres.map((g) => g.name)
    // Both Fiction books are blocked for tagged (adult tag, explicit); Mystery is only on the explicit Book Solo.
    expect(await genres('root', 'Fiction')).toEqual(['Fiction'])
    expect(await genres('tagged', 'Fiction')).toEqual([])
    expect(await genres('root', 'Mystery')).toEqual(['Mystery'])
    for (const name of ['restricted', 'guest']) expect(await genres(name, 'Mystery')).toEqual([])
  })

  test('podcast search tags and genres hold nothing only a blocked podcast carries (P2-R21)', async () => {
    const { deps, stats, podcastLibrary } = await setup()
    deps.sqlite.run('UPDATE podcasts SET tags = \'["secret-tag"]\', genres = \'["secret-genre"]\', explicit = 1')
    const search = async (username: string, q: string) => (await stats.search(podcastLibrary, await fixtureUser(deps, username), q, 12)) as { tags: Array<{ name: string }>; genres: Array<{ name: string }> }
    const root = await search('root', 'secret')
    expect([root.tags.map((t) => t.name), root.genres.map((g) => g.name)]).toEqual([['secret-tag'], ['secret-genre']])
    for (const name of ['tagged', 'restricted', 'guest']) {
      const mine = await search(name, 'secret')
      expect([mine.tags, mine.genres]).toEqual([[], []])
    }
  })

  test('stats: largest and longest lists omit the blocked items, for every restricted actor; authors and genres aggregates stay library-wide (P2-R21, known leak)', async () => {
    const { deps, stats, bookLibrary, ids } = await setup()
    const listIds = (list: unknown) => (list as Array<{ id: string }>).map((i) => i.id)
    const statsFor = async (username: string) => (await stats.getStats(bookLibrary, await fixtureUser(deps, username))) as Record<string, unknown>
    const all = await statsFor('root')
    expect([listIds(all.largestItems), listIds(all.longestItems)]).toEqual([[ids.book1, ids.solo, ids.ebook], [ids.book1, ids.solo, ids.ebook]])
    // tagged: Book 1 (tag adult) and Book Solo (explicit) blocked; restricted and guest: Book Solo (explicit) blocked.
    const expected: Record<string, string[]> = { tagged: [ids.ebook], restricted: [ids.book1, ids.ebook], guest: [ids.book1, ids.ebook] }
    for (const [name, visible] of Object.entries(expected)) {
      const mine = await statsFor(name)
      expect([name, listIds(mine.largestItems), listIds(mine.longestItems)]).toEqual([name, visible, visible])
      expect(JSON.stringify([mine.largestItems, mine.longestItems])).not.toContain('Book Solo')
      expect(mine.authorsWithCount).toEqual(all.authorsWithCount)
      expect(mine.genresWithCount).toEqual(all.genresWithCount)
    }
  })

  test('stats: a blocked podcast is absent from largest and longest items (P2-R21)', async () => {
    const { deps, stats, podcastLibrary, ids } = await setup()
    const listIds = async (username: string) => {
      const s = (await stats.getStats(podcastLibrary, await fixtureUser(deps, username))) as { largestItems: Array<{ id: string }>; longestItems: Array<{ id: string }> }
      return [s.largestItems.map((i) => i.id), s.longestItems.map((i) => i.id)]
    }
    expect(await listIds('tagged')).toEqual([[ids.podcast], [ids.podcast]])
    deps.sqlite.run('UPDATE podcasts SET explicit = 1')
    expect(await listIds('root')).toEqual([[ids.podcast], [ids.podcast]])
    for (const name of ['tagged', 'restricted', 'guest']) expect(await listIds(name)).toEqual([[], []])
  })

  test('stats: key order for books and podcasts', async () => {
    const { deps, stats, bookLibrary, podcastLibrary } = await setup()
    expect(Object.keys(await stats.getStats(bookLibrary, await fixtureUser(deps, 'root')))).toEqual(['largestItems', 'totalAuthors', 'authorsWithCount', 'totalGenres', 'genresWithCount', 'totalItems', 'longestItems', 'totalSize', 'totalDuration', 'numAudioTracks'])
    expect(Object.keys(await stats.getStats(podcastLibrary, await fixtureUser(deps, 'root')))).toEqual(['largestItems', 'totalGenres', 'genresWithCount', 'totalItems', 'longestItems', 'totalSize', 'totalDuration', 'numAudioTracks'])
  })
})
