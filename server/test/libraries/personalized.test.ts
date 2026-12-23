import { describe, expect, test } from 'bun:test'
import { eq } from 'drizzle-orm'
import { authors, bookSeries, books, libraries, libraryItems, mediaProgresses, podcastEpisodes, series, users } from '../../src/db/schema'
import { makeApp, useTempDir } from '../auth/helpers'
import { fixtureItemIds, fixtureUser } from '../helpers/fixture-items'

useTempDir()

type Shelf = { id: string; label: string; labelStringKey: string; type: string; entities: Array<{ id: string; media?: any; recentEpisode?: { id: string } }>; total: number }
let uid = 0
const newId = () => `00000000-0000-4000-8000-${String(++uid).padStart(12, '0')}`

/**
 * Several shelves are 60-day windows on `createdAt`, and the fixture DB is a snapshot from the day it was built. Every test works
 * on a copy whose rows were created now, so none of them depends on the date it runs.
 */
async function setup() {
  const { deps } = await makeApp()
  const now = new Date()
  await deps.db.update(libraryItems).set({ createdAt: now })
  await deps.db.update(series).set({ createdAt: now })
  await deps.db.update(authors).set({ createdAt: now })
  await deps.db.update(podcastEpisodes).set({ createdAt: now })
  const ids = fixtureItemIds()
  const library = async (mediaType: 'book' | 'podcast') => (await deps.libraries.getAllWithFolders()).find((l) => l.mediaType === mediaType)!
  const shelves = async (mediaType: 'book' | 'podcast', actor: string, limit = 10, include: string[] = []) =>
    (await deps.areas.libraries.personalized.getPersonalizedShelves(await library(mediaType), await fixtureUser(deps, actor), include, limit)) as Shelf[]
  const mediaIdOf = async (itemId: string) => (await deps.db.select().from(libraryItems).where(eq(libraryItems.id, itemId)))[0]!.mediaId!
  const seriesA = (await deps.db.select().from(series))[0]!
  const progress = async (actor: string, mediaItemId: string, v: { isFinished?: boolean; currentTime?: number; ebookProgress?: number; hide?: boolean; type?: string; podcastId?: string }) => {
    const user = await fixtureUser(deps, actor)
    await deps.db.delete(mediaProgresses).where(eq(mediaProgresses.mediaItemId, mediaItemId))
    await deps.db.insert(mediaProgresses).values({
      id: newId(), userId: user.id, mediaItemId, mediaItemType: v.type ?? 'book', podcastId: v.podcastId ?? null, duration: 100,
      currentTime: v.currentTime ?? 0, ebookProgress: v.ebookProgress ?? 0, isFinished: v.isFinished ?? false, hideFromContinueListening: v.hide ?? false,
      createdAt: now, updatedAt: now
    })
  }
  const link = (bookId: string, sequence: string | null) => deps.db.insert(bookSeries).values({ id: newId(), bookId, seriesId: seriesA.id, sequence, createdAt: now })
  return { deps, ids, library, shelves, mediaIdOf, seriesA, progress, link, now }
}

describe('PersonalizedService (legacy getPersonalizedShelves)', () => {
  test('book library as user: shelf ids, order, labels, types, entity ids and total as legacy', async () => {
    const { ids, shelves } = await setup()
    const user = await shelves('book', 'user')
    expect(user.map((s) => [s.id, s.label, s.labelStringKey, s.type])).toEqual([
      ['recently-added', 'Recently Added', 'LabelRecentlyAdded', 'book'],
      ['recent-series', 'Recent Series', 'LabelRecentSeries', 'series'],
      ['discover', 'Discover', 'LabelDiscover', 'book'],
      ['listen-again', 'Listen Again', 'LabelListenAgain', 'book'],
      ['newest-authors', 'Newest Authors', 'LabelNewestAuthors', 'authors']
    ])
    expect(Object.keys(user[0]!)).toEqual(['id', 'label', 'labelStringKey', 'type', 'entities', 'total'])
    const byId = Object.fromEntries(user.map((s) => [s.id, s]))
    expect([byId['recently-added']!.entities.map((e) => e.id).sort(), byId['recently-added']!.total]).toEqual([[ids.book1, ids.ebook, ids.solo].sort(), 3])
    expect(byId['discover']!.entities.map((e) => e.id)).toEqual([ids.ebook]) // the only book without progress and not behind a series' first
    expect(byId['listen-again']!.entities.map((e) => e.id)).toEqual([ids.solo])
    expect(byId['recent-series']!.entities).toHaveLength(1)
    expect((await shelves('book', 'tagged')).map((s) => s.id)).toEqual(['recently-added', 'discover', 'newest-authors'])
  })

  test('podcast library: newest episodes, then recently added', async () => {
    const { shelves } = await setup()
    expect((await shelves('podcast', 'root')).map((s) => [s.id, s.type])).toEqual([
      ['newest-episodes', 'episode'],
      ['recently-added', 'podcast']
    ])
  })

  test('discover: at most `limit` books, each one the user may see and has not started', async () => {
    const { shelves } = await setup()
    const all = (await shelves('book', 'root', 10)).find((s) => s.id === 'discover')!
    expect(all.entities.length).toBe(all.total)
    const one = (await shelves('book', 'root', 1)).find((s) => s.id === 'discover')!
    expect(one.entities).toHaveLength(1)
    expect(all.entities.map((e) => e.id)).toContain(one.entities[0]!.id)
    const tagged = (await shelves('book', 'tagged')).find((s) => s.id === 'discover')!
    const allowed = new Set((await shelves('book', 'tagged')).find((s) => s.id === 'recently-added')!.entities.map((e) => e.id))
    for (const e of tagged.entities) expect(allowed.has(e.id)).toBe(true)
  })

  test('discover leaves out a book the user started', async () => {
    const { ids, shelves, mediaIdOf, progress } = await setup()
    await progress('root', await mediaIdOf(ids.ebook), { currentTime: 5 })
    expect((await shelves('book', 'root')).find((s) => s.id === 'discover')!.entities.map((e) => e.id)).not.toContain(ids.ebook)
  })

  describe('hideFromContinueListening', () => {
    test('book: an in-progress book is on the continue shelf until its progress is hidden', async () => {
      const { ids, shelves, mediaIdOf, progress } = await setup()
      const mediaId = await mediaIdOf(ids.book1)
      await progress('user', mediaId, { currentTime: 30 })
      const continueIds = async () => (await shelves('book', 'user')).filter((s) => s.id.startsWith('continue-')).flatMap((s) => s.entities.map((e) => e.id))
      expect(await continueIds()).toEqual([ids.book1])
      await progress('user', mediaId, { currentTime: 30, hide: true })
      expect(await continueIds()).toEqual([])
    })

    test('podcast: an in-progress episode is on the continue shelf until its progress is hidden', async () => {
      const { deps, ids, shelves, progress } = await setup()
      const episode = (await deps.db.select().from(podcastEpisodes))[0]!
      const mediaId = (await deps.db.select().from(libraryItems).where(eq(libraryItems.id, ids.podcast)))[0]!.mediaId!
      await progress('user', episode.id, { currentTime: 30, type: 'podcastEpisode', podcastId: mediaId })
      const continued = async () => (await shelves('podcast', 'user')).filter((s) => s.id === 'continue-listening').flatMap((s) => s.entities.map((e) => [e.id, e.recentEpisode!.id]))
      expect(await continued()).toEqual([[ids.podcast, episode.id]])
      await progress('user', episode.id, { currentTime: 30, type: 'podcastEpisode', podcastId: mediaId, hide: true })
      expect(await continued()).toEqual([])
    })
  })

  describe('continue reading and read again (ebook-only books)', () => {
    test('an ebook in progress is on continue-reading, not continue-listening; finished, on read-again', async () => {
      const { ids, shelves, mediaIdOf, progress } = await setup()
      const mediaId = await mediaIdOf(ids.ebook)
      await progress('user', mediaId, { ebookProgress: 0.4 })
      let list = await shelves('book', 'user')
      expect(list.find((s) => s.id === 'continue-reading')).toMatchObject({ label: 'Continue Reading', labelStringKey: 'LabelContinueReading', type: 'book', total: 1 })
      expect(list.find((s) => s.id === 'continue-reading')!.entities.map((e) => e.id)).toEqual([ids.ebook])
      expect(list.some((s) => s.id === 'continue-listening')).toBe(false)
      await progress('user', mediaId, { ebookProgress: 1, isFinished: true })
      list = await shelves('book', 'user')
      expect(list.find((s) => s.id === 'read-again')).toMatchObject({ label: 'Read Again', labelStringKey: 'LabelReadAgain', type: 'book' })
      expect(list.find((s) => s.id === 'read-again')!.entities.map((e) => e.id)).toEqual([ids.ebook])
      expect(list.find((s) => s.id === 'listen-again')!.entities.map((e) => e.id)).not.toContain(ids.ebook)
      expect(list.some((s) => s.id === 'continue-reading')).toBe(false)
    })
  })

  describe('continue series', () => {
    // Series A holds Book 1 (sequence from the fixture). Book Solo joins it later.
    test('a finished book and nothing in progress: the next unfinished book the user may see, with its series sequence', async () => {
      const { deps, ids, shelves, mediaIdOf, seriesA, progress, link } = await setup()
      await deps.db.delete(mediaProgresses)
      await link(await mediaIdOf(ids.solo), '9')
      await progress('user', await mediaIdOf(ids.book1), { isFinished: true, currentTime: 100 })
      const shelf = (await shelves('book', 'user')).find((s) => s.id === 'continue-series')!
      expect([shelf.label, shelf.labelStringKey, shelf.type, shelf.total]).toEqual(['Continue Series', 'LabelContinueSeries', 'book', 1])
      expect(shelf.entities.map((e) => e.id)).toEqual([ids.solo])
      expect(shelf.entities[0]!.media.metadata.series).toEqual({ id: seriesA.id, name: seriesA.name, sequence: '9' })
    })

    test('a book of the series in progress, or the series hidden by the user, takes it off the shelf', async () => {
      const { deps, ids, shelves, mediaIdOf, seriesA, progress, link } = await setup()
      await deps.db.delete(mediaProgresses)
      await link(await mediaIdOf(ids.solo), '9')
      await progress('user', await mediaIdOf(ids.book1), { isFinished: true, currentTime: 100 })
      const has = async () => (await shelves('book', 'user')).some((s) => s.id === 'continue-series')
      expect(await has()).toBe(true)
      await progress('user', await mediaIdOf(ids.solo), { currentTime: 10 })
      expect(await has()).toBe(false)
      await deps.db.delete(mediaProgresses).where(eq(mediaProgresses.mediaItemId, await mediaIdOf(ids.solo)))
      expect(await has()).toBe(true)
      const user = await fixtureUser(deps, 'user')
      await deps.db.update(users).set({ extraData: { ...(user.extraData as object), seriesHideFromContinueListening: [seriesA.id] } as never }).where(eq(users.id, user.id))
      expect(await has()).toBe(false)
    })

    test('the next book is one the user may see: restricted cannot see the explicit Book Solo, so the series is skipped', async () => {
      const { deps, ids, shelves, mediaIdOf, progress, link } = await setup()
      await deps.db.delete(mediaProgresses)
      await link(await mediaIdOf(ids.solo), '9')
      await progress('restricted', await mediaIdOf(ids.book1), { isFinished: true, currentTime: 100 })
      expect((await shelves('book', 'restricted')).some((s) => s.id === 'continue-series')).toBe(false)
      expect((await shelves('book', 'user')).some((s) => s.id === 'continue-series')).toBe(false) // nothing finished for user
    })

    test('onlyShowLaterBooksInContinueSeries: only a book after the highest finished sequence', async () => {
      const { deps, ids, library, shelves, mediaIdOf, progress, link, seriesA } = await setup()
      await deps.db.delete(mediaProgresses)
      await deps.db.update(bookSeries).set({ sequence: '3' }).where(eq(bookSeries.seriesId, seriesA.id)) // Book 1 is #3
      await link(await mediaIdOf(ids.solo), '2')
      await progress('user', await mediaIdOf(ids.book1), { isFinished: true, currentTime: 100 })
      const next = async () => (await shelves('book', 'user')).find((s) => s.id === 'continue-series')?.entities.map((e) => e.id)
      expect(await next()).toEqual([ids.solo]) // setting off: any unfinished book, here #2
      await deps.db.update(libraries).set({ settings: { ...(await library('book')).settings, onlyShowLaterBooksInContinueSeries: true } }).where(eq(libraries.mediaType, 'book'))
      expect(await next()).toBeUndefined() // #2 is not after #3
      await link(await mediaIdOf(ids.ebook), '4')
      expect(await next()).toEqual([ids.ebook])
    })

    // Upstream #5008
    test.each(['', ' ', null])('onlyShowLaterBooksInContinueSeries: a finished book with a blank sequence (%j) has no later book', async (blank) => {
      const { deps, ids, library, shelves, mediaIdOf, progress, link, seriesA } = await setup()
      await deps.db.delete(mediaProgresses)
      await deps.db.update(bookSeries).set({ sequence: blank }).where(eq(bookSeries.seriesId, seriesA.id))
      await link(await mediaIdOf(ids.solo), '1')
      await progress('user', await mediaIdOf(ids.book1), { isFinished: true, currentTime: 100 })
      await deps.db.update(libraries).set({ settings: { ...(await library('book')).settings, onlyShowLaterBooksInContinueSeries: true } }).where(eq(libraries.mediaType, 'book'))
      const next = async () => (await shelves('book', 'user')).find((s) => s.id === 'continue-series')?.entities.map((e) => e.id)
      expect(await next()).toBeUndefined()
      // a numbered finished book beside it decides
      await progress('user', await mediaIdOf(ids.solo), { isFinished: true, currentTime: 100 })
      await link(await mediaIdOf(ids.ebook), '2')
      expect(await next()).toEqual([ids.ebook])
    })
  })
})

describe('series books (browse)', () => {
  // Upstream #5008
  test.each(['', ' ', null])('a book with a blank sequence (%j) comes last', async (blank) => {
    const { deps, ids, library, mediaIdOf, seriesA, link } = await setup()
    await deps.db.update(bookSeries).set({ sequence: blank }).where(eq(bookSeries.seriesId, seriesA.id))
    await link(await mediaIdOf(ids.solo), '1')
    const { series: found } = await deps.areas.libraries.browse.getSeries(await library('book'), await fixtureUser(deps, 'user'), { sortDesc: false, include: [], limit: 10, offset: 0 })
    expect((found[0] as { books: Array<{ id: string }> }).books.map((b) => b.id)).toEqual([ids.solo, ids.book1])
  })
})

describe('series filters on publishers and languages (browse)', () => {
  test('a series is listed when one of its books has the publisher or language, and not for another value', async () => {
    const { deps, ids, library, mediaIdOf } = await setup()
    await deps.db.update(books).set({ publisher: 'Fixture Press', language: 'en' }).where(eq(books.id, await mediaIdOf(ids.book1)))
    const lib = await library('book')
    const user = await fixtureUser(deps, 'user')
    const b64 = (v: string) => encodeURIComponent(Buffer.from(v).toString('base64'))
    const count = async (filterBy: string) => (await deps.areas.libraries.browse.getSeries(lib, user, { filterBy, sortDesc: false, include: [], limit: 10, offset: 0 })).series.length
    expect([await count(`publishers.${b64('Fixture Press')}`), await count(`languages.${b64('en')}`)]).toEqual([1, 1])
    expect([await count(`publishers.${b64('Other Press')}`), await count(`languages.${b64('de')}`)]).toEqual([0, 0])
  })
})

describe('authors and narrators (browse)', () => {
  test('admin and root list an author without books; a user does not', async () => {
    const { deps, library } = await setup()
    const lib = await library('book')
    await deps.db.insert(authors).values({ id: newId(), name: 'Nobody Wrote', lastFirst: 'Wrote, Nobody', libraryId: lib.id, createdAt: new Date(), updatedAt: new Date() })
    const names = async (actor: string) => (await deps.areas.libraries.browse.getAuthors(lib, await fixtureUser(deps, actor), { sortBy: 'name', sortDesc: false, paging: null })).authors.map((a) => [a.name, a.numBooks])
    const base = [['Author One', 1], ['Author Three', 1], ['Author Two', 1]]
    expect(await names('user')).toEqual(base)
    for (const actor of ['admin', 'root']) expect(await names(actor)).toEqual([...base, ['Nobody Wrote', 0]])
  })

  test('narrators: a user only gets the narrators of books they may see (P2-R25, fixed legacy leak)', async () => {
    const { deps, library } = await setup()
    const lib = await library('book')
    const narrators = async (actor: string) => deps.areas.libraries.browse.getNarrators(lib, await fixtureUser(deps, actor))
    const one = { id: encodeURIComponent(Buffer.from('Narrator One').toString('base64')), name: 'Narrator One', numBooks: 1 }
    const two = { id: encodeURIComponent(Buffer.from('Narrator Two').toString('base64')), name: 'Narrator Two', numBooks: 1 }
    expect(await narrators('root')).toEqual([one, two])
    // Narrator One reads the explicit Book Solo, Narrator Two the Book 1 tagged `adult`.
    for (const actor of ['restricted', 'guest']) expect(await narrators(actor)).toEqual([two])
    expect(await narrators('tagged')).toEqual([])
  })
})
