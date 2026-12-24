import { describe, expect, spyOn, test } from 'bun:test'
import { eq, sql } from 'drizzle-orm'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { authors, bookSeries, books, libraryItems, podcastEpisodes, series } from '../../src/db/schema'
import { AuthorFinder } from '../../src/services/metadata/author-finder'
import { Audnexus } from '../../src/services/metadata/providers/audnexus'
import { MatchCrash, QuickMatch, type MatchItems, type PodcastFeedReader } from '../../src/services/metadata/quick-match'
import { isPodcastMedia, type BookExpanded, type LibraryItemExpanded } from '../../src/services/library-items'
import { BASE, login, makeApp, post, useTempDir } from '../auth/helpers'
import { recordingPorts, wrongRecipients } from '../helpers/recording-ports'
import { replay } from './record'

useTempDir()

const BOOK_SOLO = '9275ed7d-aa96-41ba-a0dd-f71f665031c8'
const BOOK_ONE = '7ae8a326-77b4-473d-910c-7a76794365a2'
const PODCAST = '24f6941e-d8ee-47ac-8d26-e329fb6e1e7c'
const BOOKS_LIBRARY = '0d9693ea-6530-4308-81d2-031badf5d98f'
const AUTHOR_TWO = 'c59d3101-50eb-4b4d-8050-944da1df161a'

/** What the stub custom provider answers first (`contract/stubs/metadata.ts`), without a cover. */
const MATCH = { title: 'Matched', subtitle: 'Sub', author: 'Stub,Author', publishedYear: '2001', genres: ['Fantasy'], tags: ['a'], series: [{ series: 'Stub Saga', sequence: '2' }], language: 'English' }

const items: MatchItems = { uploadCoverFromUrl: async () => ({ error: 'no' }), checkRemoveAuthorsWithNoBooks: async () => {}, checkRemoveEmptySeries: async () => {} }

async function setup(match: Record<string, unknown>[] = [MATCH], feeds?: Partial<PodcastFeedReader>) {
  const { ports, calls } = recordingPorts()
  const made = await makeApp({ ports })
  const { deps } = made
  const bookFinder = { search: async () => match.map((m) => structuredClone(m)) }
  const podcastFinder = { search: async () => match.map((m) => structuredClone(m)) }
  const podcastFeeds: PodcastFeedReader = { getPodcastFeed: async () => null, findMatchingEpisodesInFeed: () => null, ...feeds }
  const qm = new QuickMatch({ db: deps.db, settings: deps.settings, libraryItems: deps.libraryItems, filterData: deps.filterData, ports, bookFinder: bookFinder as never, podcastFinder: podcastFinder as never, podcastFeeds })
  const item = async (id: string) => (await deps.libraryItems.getExpandedById(id))!
  const emits = () => calls.filter((c) => c.port === 'realtime').map((c) => [c.method, c.args[0]])
  return { ...made, ports, calls, qm, item, emits }
}

describe('Scanner.quickMatchLibraryItem', () => {
  test('defaults only fill empty fields; authors and series are added only when the book has none', async () => {
    const { qm, item, emits, deps } = await setup()
    const solo = await item(BOOK_SOLO)
    const result = await qm.quickMatchLibraryItem(items, solo, {})
    expect('updated' in result && result.updated).toBe(true)
    const [row] = await deps.db.select().from(books).where(eq(books.id, solo.mediaId!))
    // Book Solo has a title and an author: they stay; it has no series or subtitle: those are filled
    expect([row!.title, row!.subtitle, solo.media.title]).toEqual(['Book Solo', 'Sub', 'Book Solo'])
    expect((solo.media as BookExpanded).authors.map((a) => a.name)).toEqual(['Author Two'])
    expect((solo.media as { series: { name: string }[] }).series.map((s) => s.name)).toEqual(['Stub Saga'])
    expect(emits()).toEqual([
      ['emitter', 'series_added'],
      ['libraryItemEmitter', 'item_updated']
    ])
  })

  test('overrideDetails replaces authors and series, in legacy emit order, and changes the item in place', async () => {
    const { qm, item, emits, calls } = await setup()
    const one = await item(BOOK_ONE)
    await qm.quickMatchLibraryItem(items, one, { overrideDetails: true })
    expect(one.media.title).toBe('Matched')
    expect((one.media as BookExpanded).authors.map((a) => a.name)).toEqual(['Stub', 'Author'])
    expect((one.media as { series: { name: string }[] }).series.map((s) => s.name)).toEqual(['Stub Saga'])
    expect(emits()).toEqual([
      ['emitter', 'author_added'],
      ['emitter', 'author_added'],
      ['emitter', 'series_added'],
      ['libraryItemEmitter', 'item_updated']
    ])
    // item_updated carries the same (changed) instance
    expect(calls.at(-1)!.args[1]).toBe(one)
    expect(wrongRecipients(calls)).toEqual([])
  })

  test('a series the book already has: only its sequence is updated', async () => {
    const matches = [structuredClone(MATCH)]
    const { qm, item, emits, deps } = await setup(matches)
    const one = await item(BOOK_ONE)
    await qm.quickMatchLibraryItem(items, one, { overrideDetails: true })
    ;(matches[0]!.series as { sequence: string }[])[0]!.sequence = '3'
    const before = emits().length
    const result = await qm.quickMatchLibraryItem(items, one, { overrideDetails: true })
    expect('updated' in result && result.updated).toBe(true)
    const rows = await deps.db.select().from(bookSeries).where(eq(bookSeries.bookId, one.mediaId!))
    expect(rows.map((r) => r.sequence)).toEqual(['3'])
    expect(emits().slice(before)).toEqual([['libraryItemEmitter', 'item_updated']])
  })

  // Upstream #5008: Audible and Storytel answer '' for a series without a position
  test('a blank sequence from the provider is stored as null, on a new and on an existing link', async () => {
    const matches = [{ ...MATCH, series: [{ series: 'Stub Saga', sequence: '' }] }]
    const { qm, item, deps } = await setup(matches)
    const one = await item(BOOK_ONE)
    const stored = async () => (await deps.db.select().from(bookSeries).where(eq(bookSeries.bookId, one.mediaId!))).map((r) => r.sequence)
    await qm.quickMatchLibraryItem(items, one, { overrideDetails: true })
    expect(await stored()).toEqual([null])
    matches[0]!.series[0]!.sequence = '3'
    await qm.quickMatchLibraryItem(items, one, { overrideDetails: true })
    expect(await stored()).toEqual(['3'])
    matches[0]!.series[0]!.sequence = ' '
    await qm.quickMatchLibraryItem(items, one, { overrideDetails: true })
    expect(await stored()).toEqual([null])
  })

  test('unique-constraint fallbacks: a series or link that already exists is loaded, not created again (legacy catches SequelizeUniqueConstraintError)', async () => {
    const { qm, item, emits, deps } = await setup()
    const stale = await item(BOOK_ONE)
    await qm.quickMatchLibraryItem(items, await item(BOOK_ONE), { overrideDetails: true })
    const before = emits().length
    // `stale` does not know the series or the link yet, and the name lookup misses (a race): both inserts conflict
    spyOn(qm as never as { getSeriesByNameAndLibrary: () => unknown }, 'getSeriesByNameAndLibrary').mockResolvedValue(undefined as never)
    await qm.quickMatchLibraryItem(items, stale, { overrideDetails: true })
    expect(await deps.db.select().from(series).where(eq(series.name, 'Stub Saga'))).toHaveLength(1)
    expect(await deps.db.select().from(bookSeries).where(eq(bookSeries.bookId, stale.mediaId!))).toHaveLength(1)
    expect((stale.media as { series: { name: string }[] }).series.map((x) => x.name)).toEqual(['Stub Saga'])
    expect(
      emits()
        .slice(before)
        .some(([, name]) => name === 'series_added')
    ).toBe(false)
  })

  test('scannerPreferMatchedMetadata turns both overrides on when neither is given', async () => {
    const { qm, item, deps } = await setup()
    deps.settings.serverSettings.scannerPreferMatchedMetadata = true
    const options = {}
    await qm.quickMatchLibraryItem(items, await item(BOOK_SOLO), options)
    expect(options).toEqual({ overrideCover: true, overrideDetails: true })
  })

  test('no result answers the provider warning and changes nothing', async () => {
    const { qm, item, emits } = await setup([])
    expect(await qm.quickMatchLibraryItem(items, await item(BOOK_SOLO), { provider: 'custom-x' })).toEqual({ warning: 'No custom-x match found' })
    expect(emits()).toEqual([])
  })

  test('nothing new: not updated, no emit, no write', async () => {
    const { qm, item, emits } = await setup([{ title: 'Book Solo' }])
    const result = await qm.quickMatchLibraryItem(items, await item(BOOK_SOLO), { overrideDetails: true })
    expect('updated' in result && result.updated).toBe(false)
    expect(emits()).toEqual([])
  })

  test('a failed cover download is a warning in the log, not a change', async () => {
    const { qm, item } = await setup([{ cover: 'http://127.0.0.1/c.jpg' }])
    const one = await item(BOOK_ONE)
    const result = await qm.quickMatchLibraryItem(items, one, {})
    expect(['updated' in result && result.updated, one.media.coverPath]).toEqual([false, null])
  })
})

describe('Scanner.quickMatchPodcastEpisodes', () => {
  const unmatched = async (item: LibraryItemExpanded) => (isPodcastMedia(item.media) ? item.media.podcastEpisodes.filter((e) => !e.enclosureURL) : [])

  test('unmatched episodes and no feed URL: rejects (legacy getPodcastFeed(null) throws and the process exits, P2-R26)', async () => {
    const { qm, item } = await setup()
    const podcast = await item(PODCAST)
    expect((await unmatched(podcast)).length).toBe(2)
    await expect(qm.quickMatchPodcastEpisodes(podcast, {})).rejects.toBeInstanceOf(MatchCrash)
  })

  test('updates the episodes in place and in the DB, answering how many changed', async () => {
    const feed = { episodes: [{ title: 'Episode One', description: 'desc', enclosure: { url: 'https://feed.test/1.mp3', length: '10', type: 'audio/mpeg' }, publishedAt: 1000 }] }
    const { qm, item, deps } = await setup([], { getPodcastFeed: async () => feed as never, findMatchingEpisodesInFeed: (_f, title) => (title === 'Episode One' ? [{ episode: feed.episodes[0]! as never }] : []) })
    const podcast = await item(PODCAST)
    if (!isPodcastMedia(podcast.media)) throw new Error('fixture')
    podcast.media.feedURL = 'https://feed.test/rss'
    expect(await qm.quickMatchPodcastEpisodes(podcast, {})).toBe(1)
    const ep = podcast.media.podcastEpisodes.find((e) => e.title === 'Episode One')!
    expect([ep.enclosureURL, ep.description, ep.publishedAt?.getTime()]).toEqual(['https://feed.test/1.mp3', 'desc', 1000])
    const [row] = await deps.db.select().from(podcastEpisodes).where(eq(podcastEpisodes.id, ep.id))
    expect(row!.enclosureURL).toBe('https://feed.test/1.mp3')
  })

  test('all episodes matched: 0 without reading a feed', async () => {
    const { qm, item } = await setup([], { getPodcastFeed: () => Promise.reject(new Error('not read')) })
    const podcast = await item(PODCAST)
    if (!isPodcastMedia(podcast.media)) throw new Error('fixture')
    for (const e of podcast.media.podcastEpisodes) e.enclosureURL = 'x'
    expect(await qm.quickMatchPodcastEpisodes(podcast, {})).toBe(0)
  })
})

describe('Scanner.matchLibraryItems', () => {
  test('a library-match-all task, chunks of 100, results on the task, finished with the description cleared', async () => {
    const { qm, deps, calls } = await setup()
    const library = (await deps.libraries.findByIdWithFolders(BOOKS_LIBRARY))!
    const increments = spyOn(qm as never as { getLibraryItemsIncrement: (...a: unknown[]) => unknown }, 'getLibraryItemsIncrement')
    const tasks = calls.length
    await qm.matchLibraryItems(items, library)
    expect(increments.mock.calls).toEqual([[0, 100, BOOKS_LIBRARY]])
    const own = calls.slice(tasks).filter((c) => c.port !== 'realtime')
    expect(own.map((c) => `${c.port}.${c.method}`)).toEqual(['scan.isScanning', 'scan.addScanning', 'tasks.createAndAddTask', ...Array(3).fill('scan.isScanCanceled'), 'scan.removeScanning', 'tasks.taskFinished'])
    expect(own[2]!.args).toEqual(['library-match-all', { text: 'Matching books in "Books"', key: 'MessageTaskMatchingBooksInLibrary', subs: ['Books'] }, null, true, { libraryId: BOOKS_LIBRARY }])
    const task = own.at(-1)!.args[0] as { data: { scanResults: { updated: number; text: string } } }
    expect(task.data.scanResults).toMatchObject({ added: 0, updated: 3, missing: 0 })
    expect(task.data.scanResults.text).toMatch(/^3 updated \(/)
  })

  test('reads items in createdAt order, rowid breaking ties (legacy getLibraryItemsIncrement)', async () => {
    const { qm, deps } = await setup()
    const byRowid = (
      await deps.db
        .select({ id: libraryItems.id })
        .from(libraryItems)
        .where(eq(libraryItems.libraryId, BOOKS_LIBRARY))
        .orderBy(sql`rowid`)
    ).map((r) => r.id)
    expect(byRowid.length).toBeGreaterThan(2)
    // The first row by rowid becomes the newest, the last the oldest
    for (const [i, id] of byRowid.entries())
      await deps.db
        .update(libraryItems)
        .set({ createdAt: new Date(2020, 0, 10 - i) })
        .where(eq(libraryItems.id, id))
    const read = (qm as never as { getLibraryItemsIncrement: (o: number, l: number, id: string) => Promise<{ id: string }[]> }).getLibraryItemsIncrement
    expect((await read.call(qm, 0, 100, BOOKS_LIBRARY)).map((i) => i.id)).toEqual([...byRowid].reverse())
    expect((await read.call(qm, 1, 1, BOOKS_LIBRARY)).map((i) => i.id)).toEqual([byRowid.at(-2)!])
  })

  test('an error mid-run fails the task and still clears the scanning flag and finishes the task', async () => {
    const { qm, deps, ports, calls } = await setup()
    spyOn(qm, 'quickMatchLibraryItem').mockRejectedValue(new Error('boom'))
    const real = ports.tasks.createAndAddTask.bind(ports.tasks)
    let task: ReturnType<typeof real> | undefined
    const failed: unknown[] = []
    spyOn(ports.tasks, 'createAndAddTask').mockImplementation((...a) => {
      task = real(...a)
      const setFailed = task.setFailed.bind(task)
      task.setFailed = (msg) => {
        failed.push(msg)
        setFailed(msg)
      }
      return task
    })
    await expect(qm.matchLibraryItems(items, (await deps.libraries.findByIdWithFolders(BOOKS_LIBRARY))!)).rejects.toThrow('boom')
    expect(failed).toEqual([{ text: 'Failed', key: 'MessageTaskFailed' }])
    const methods = calls.filter((c) => c.port === 'scan' || c.port === 'tasks').map((c) => `${c.port}.${c.method}`)
    expect(methods.slice(-2)).toEqual(['scan.removeScanning', 'tasks.taskFinished'])
    expect(calls.at(-1)!.args[0]).toBe(task)
  })

  test('a canceled match stops after the item it was on', async () => {
    const { qm, deps, ports } = await setup()
    spyOn(ports.scan, 'isScanCanceled').mockReturnValue(true)
    const finished = spyOn(ports.tasks, 'createAndAddTask')
    await qm.matchLibraryItems(items, (await deps.libraries.findByIdWithFolders(BOOKS_LIBRARY))!)
    const task = finished.mock.results[0]!.value as { data: { scanResults: { updated: number } } }
    expect(task.data.scanResults.updated).toBe(1)
  })

  test('podcast libraries and a library already scanning return before any task', async () => {
    const { qm, deps, ports, calls } = await setup()
    await qm.matchLibraryItems(items, (await deps.libraries.findByIdWithFolders('3959f9a2-d2a4-44d7-bb8c-c6de95a5f484'))!)
    spyOn(ports.scan, 'isScanning').mockReturnValue(true)
    await qm.matchLibraryItems(items, (await deps.libraries.findByIdWithFolders(BOOKS_LIBRARY))!)
    expect(calls.some((c) => c.method === 'createAndAddTask')).toBe(false)
  })
})

describe('match routes', () => {
  const token = async (app: Parameters<typeof login>[0]) => ((await (await login(app, 'admin')).json()) as { user: { accessToken: string; id: string } }).user

  test('batch quickmatch answers 200 and then tells the user batch_quickmatch_complete with legacy counts', async () => {
    const { app, deps, calls } = await setup()
    const user = await token(app)
    const match = spyOn(deps.areas.metadata, 'quickMatchLibraryItem')
    match.mockResolvedValueOnce({ updated: true, libraryItem: {} }).mockResolvedValueOnce({ warning: 'No google match found' })
    const res = await post(app, '/api/items/batch/quickmatch', { libraryItemIds: [BOOK_SOLO, BOOK_ONE], options: { provider: 'custom-x', overrideDetails: 0 } }, { authorization: `Bearer ${user.accessToken}` })
    expect([res.status, await res.text()]).toEqual([200, 'OK'])
    // The batch runs after the answer: wait (bounded) for its completion message
    for (let i = 0; i < 100 && !calls.some((c) => c.method === 'clientEmitter'); i++) await Bun.sleep(10)
    expect(match.mock.calls.map((c) => c[2])).toEqual([
      { provider: 'custom-x', overrideDetails: false },
      { provider: 'custom-x', overrideDetails: false }
    ])
    expect(calls.filter((c) => c.method === 'clientEmitter').map((c) => c.args)).toEqual([[user.id, 'batch_quickmatch_complete', { success: true, updates: 1, unmatched: 1 }]])
  })

  test('isMatching is true during a batch, a single match and a match-all, also while a batch goes from one item to the next', async () => {
    const { app, deps, calls } = await setup()
    const user = await token(app)
    const { metadata } = deps.areas
    const seen: boolean[] = []
    const match = spyOn(metadata, 'quickMatchLibraryItem').mockImplementation(async () => (seen.push(metadata.isMatching()), { warning: 'none' }))
    await post(app, '/api/items/batch/quickmatch', { libraryItemIds: [BOOK_SOLO, BOOK_ONE] }, { authorization: `Bearer ${user.accessToken}` })
    for (let i = 0; i < 100 && !calls.some((c) => c.method === 'clientEmitter'); i++) await Bun.sleep(10)
    match.mockRestore()
    expect(seen).toEqual([true, true])
    await Bun.sleep(0)
    expect(metadata.isMatching()).toBe(false)

    const item = (await deps.libraryItems.getExpandedById(BOOK_SOLO))!
    const library = (await deps.libraries.findByIdWithFolders(item.libraryId!))!
    for (const run of [() => metadata.quickMatchLibraryItem(deps.areas.items, item, { provider: 'custom-none' }), () => metadata.matchLibraryItems(deps.areas.items, { ...library, mediaType: 'podcast' })]) {
      const running = run().catch(() => {})
      expect(metadata.isMatching()).toBe(true)
      await running
      expect(metadata.isMatching()).toBe(false)
    }
  })

  test('isMatching is true during an author match, and false again when it finds nobody or fails', async () => {
    const { app, deps } = await setup()
    const user = await token(app)
    const { metadata } = deps.areas
    const seen: boolean[] = []
    const find = spyOn(metadata.authorFinder, 'findAuthorByName').mockImplementation(async () => (seen.push(metadata.isMatching()), null))
    const match = async () => (await post(app, `/api/authors/${AUTHOR_TWO}/match`, { q: 'Nobody' }, { authorization: `Bearer ${user.accessToken}` })).status
    expect(await match()).toBe(404)
    expect(metadata.isMatching()).toBe(false)
    find.mockImplementation(async () => {
      seen.push(metadata.isMatching())
      throw new Error('no provider')
    })
    expect(await match()).toBe(500)
    expect([seen, metadata.isMatching()]).toEqual([[true, true], false])
  })

  test('batch quickmatch with ids Sequelize cannot take answers 400 (legacy throws and exits, P2-R26)', async () => {
    const { app } = await setup()
    const user = await token(app)
    for (const libraryItemIds of [{ length: 1 }, [[BOOK_SOLO]], [{ id: BOOK_SOLO }]]) {
      const res = await post(app, '/api/items/batch/quickmatch', { libraryItemIds }, { authorization: `Bearer ${user.accessToken}` })
      expect(res.status).toBe(400)
    }
  })

  test('item match: a crash in the matcher is the 500 page (P2-R26)', async () => {
    const { app, deps } = await setup()
    const user = await token(app)
    spyOn(deps.areas.metadata, 'quickMatchLibraryItem').mockRejectedValue(new MatchCrash('boom'))
    const res = await post(app, `/api/items/${BOOK_SOLO}/match`, {}, { authorization: `Bearer ${user.accessToken}` })
    expect(res.status).toBe(500)
  })

  test('author match on a recorded Audnexus answer: asin, image and description saved, author_updated with numBooks', async () => {
    const { app, deps, calls } = await setup()
    const user = await token(app)
    const recording = JSON.parse(readFileSync(join(import.meta.dir, '../fixtures/providers/audnexus/author-by-name.json'), 'utf8'))
    const { fetch } = replay(recording.requests)
    // The route asks for region us; the recording was made without one
    const finder = new AuthorFinder(new Audnexus(((url: string) => fetch(url.replace(/[?&]region=us/, ''))) as never))
    spyOn(deps.areas.metadata.authorFinder, 'findAuthorByName').mockImplementation((name, region) => finder.findAuthorByName(name, region))
    spyOn(deps.areas.items, 'purgeImageCache').mockResolvedValue()
    spyOn(deps.areas.items, 'saveAuthorImage').mockResolvedValue({ path: '/metadata/authors/a.jpg' })

    const res = await post(app, `/api/authors/${AUTHOR_TWO}/match`, { q: 'Jane Austen' }, { authorization: `Bearer ${user.accessToken}` })
    const body = (await res.json()) as { updated: boolean; author: { asin: string; imagePath: string; description: string } }
    expect(res.status).toBe(200)
    expect(body.updated).toBe(true)
    const [row] = await deps.db.select().from(authors).where(eq(authors.id, AUTHOR_TWO))
    expect([row!.asin, row!.imagePath, !!row!.description]).toEqual([body.author.asin, '/metadata/authors/a.jpg', true])
    const emit = calls.find((c) => c.method === 'emitter')!
    expect(emit.args[0]).toBe('author_updated')
    expect((emit.args[1] as { numBooks: number }).numBooks).toBe(1)
    expect(wrongRecipients(calls)).toEqual([])
  })

  test('author match: no finder answer is a 404 text, and an answer that changes nothing is updated: false without emit or write', async () => {
    const { app, deps, calls } = await setup()
    const user = await token(app)
    const auth = { authorization: `Bearer ${user.accessToken}` }
    const finder = spyOn(deps.areas.metadata.authorFinder, 'findAuthorByName').mockResolvedValue(null as never)
    const missing = await post(app, `/api/authors/${AUTHOR_TWO}/match`, { q: 'Nobody' }, auth)
    expect([missing.status, await missing.text()]).toEqual([404, 'Author not found'])

    await deps.db.update(authors).set({ asin: 'B000TEST01' }).where(eq(authors.id, AUTHOR_TWO))
    const [before] = await deps.db.select().from(authors).where(eq(authors.id, AUTHOR_TWO))
    finder.mockResolvedValue({ asin: 'B000TEST01', name: before!.name } as never)
    const emits = calls.length
    const same = await post(app, `/api/authors/${AUTHOR_TWO}/match`, { q: 'Same' }, auth)
    expect([same.status, ((await same.json()) as { updated: boolean }).updated]).toEqual([200, false])
    expect(calls.slice(emits).some((c) => c.method === 'emitter')).toBe(false)
    const [after] = await deps.db.select().from(authors).where(eq(authors.id, AUTHOR_TWO))
    expect(after!.updatedAt).toEqual(before!.updatedAt)
  })
})
