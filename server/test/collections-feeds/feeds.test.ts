import { afterEach, describe, expect, mock, spyOn, test } from 'bun:test'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { eq, sql } from 'drizzle-orm'
import { FIXTURE_USERS } from '../../../contract/fixtures/users'
import { books, bookSeries, collectionBooks, collections, feedEpisodes, feeds, libraries, libraryItems, podcasts, series, users } from '../../src/db/schema'
import { logger } from '../../src/lib/logger'
import { feedToOldJSONMinified } from '../../src/serializers/feed'
import { BASE, makeApp, post, useTempDir } from '../auth/helpers'
import { fixtureItemIds } from '../helpers/fixture-items'
import { recordingPorts } from '../helpers/recording-ports'

useTempDir()
// A spy is restored even when its test fails partway (a failure would also break the next test that spies on the logger).
afterEach(() => mock.restore())

async function setup() {
  const { ports, calls } = recordingPorts()
  const { app, deps } = await makeApp({ ports })
  const tokenOf = async (username: keyof typeof FIXTURE_USERS) => ((await (await post(app, '/login', FIXTURE_USERS[username])).json()) as any).user.accessToken as string
  const token = await tokenOf('root')
  const send = (bearer: string | null, method: string, urlPath: string, body?: unknown) =>
    app.request(`${BASE}${urlPath}`, {
      method,
      headers: { ...(bearer ? { authorization: `Bearer ${bearer}` } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body)
    })
  const request = (method: string, urlPath: string, body?: unknown, auth = true) => send(auth ? token : null, method, urlPath, body)
  const userRow = async (username: string) => (await deps.db.select().from(users).where(eq(users.username, username)))[0]!
  /** Changes `admin`'s permissions (the fixture admin may access every library, tag and explicit item). */
  const limitAdmin = async (permissions: Record<string, unknown>) => {
    const admin = await userRow('admin')
    await deps.db.update(users).set({ permissions: { ...admin.permissions!, ...permissions } }).where(eq(users.id, admin.id))
  }
  /** `admin` as a client, with `permissions` applied first. */
  const asAdmin = async (permissions: Record<string, unknown> = {}) => {
    await limitAdmin(permissions)
    const bearer = await tokenOf('admin')
    return (method: string, urlPath: string, body?: unknown) => send(bearer, method, urlPath, body)
  }
  /** `admin`, limited to the podcasts library. */
  const restrictedAdmin = async () => asAdmin({ accessAllLibraries: false, librariesAccessible: [(await deps.db.select().from(libraries).where(eq(libraries.mediaType, 'podcast')))[0]!.id] })
  const feedCount = async () => (await deps.db.select().from(feeds)).length
  const sendAs = async (username: keyof typeof FIXTURE_USERS, method: string, urlPath: string) => send(await tokenOf(username), method, urlPath)
  return { deps, calls, request, sendAs, userRow, limitAdmin, asAdmin, restrictedAdmin, feedCount, ids: fixtureItemIds() }
}

const isErrorPage = async (res: Response) => {
  expect(res.status).toBe(500)
  expect(await res.text()).toContain('<pre>Internal Server Error</pre>')
}

const body = (slug: string, extra: Record<string, unknown> = {}) => ({ serverAddress: 'http://localhost:3333', slug, ...extra })
const idOf = async (t: Awaited<ReturnType<typeof setup>>) => ({
  collection: (await t.deps.db.select().from(collections).where(eq(collections.name, 'Fixture Collection')))[0]!.id,
  series: (await t.deps.db.select().from(series).where(eq(series.name, 'Series A')))[0]!.id
})

describe('feed socket events (legacy SocketAuthority.emitter, to users who may access the library)', () => {
  test('open emits rss_feed_open with the minified feed; close emits rss_feed_closed', async () => {
    const t = await setup()
    const res = await t.request('POST', `/api/feeds/item/${t.ids.book1}/open`, { serverAddress: 'http://localhost:3333', slug: 'my-feed' })
    expect(res.status).toBe(200)
    const opened = (await t.deps.db.select().from(feeds).where(eq(feeds.slug, 'my-feed')))[0]!
    expect(await res.json()).toEqual({ feed: feedToOldJSONMinified(opened) })
    const events = t.calls.filter((c) => c.port === 'realtime')
    expect(events.map((c) => [c.method, c.args[0], c.args[1]])).toEqual([['emitter', 'rss_feed_open', feedToOldJSONMinified(opened)]])
    const filter = events[0]!.args[2] as (user: unknown) => boolean
    // `restricted` has the books library (Book 1's); a user without it is left out.
    const restricted = await t.userRow('restricted')
    expect(filter(restricted)).toBe(true)
    expect(filter({ ...restricted, permissions: { ...restricted.permissions!, accessAllLibraries: false, librariesAccessible: [] } })).toBe(false)

    t.calls.length = 0
    expect((await t.request('POST', `/api/feeds/${opened.id}/close`)).status).toBe(200)
    expect(t.calls.filter((c) => c.port === 'realtime').map((c) => [c.args[0], c.args[1]])).toEqual([['rss_feed_closed', feedToOldJSONMinified(opened)]])
  })
})

describe('who learns of a feed: only users who may open every item in it (legacy: everyone with the library)', () => {
  const tagLimit = { accessAllTags: false, selectedTagsNotAccessible: true, itemTagsSelected: ['adult'] } // hides Book 1
  const explicitOff = { accessExplicitContent: false } // hides Book Solo
  /** Opens a feed as `send`, closes it as root, and returns who the two events reach. */
  async function audience(t: Awaited<ReturnType<typeof setup>>, route: string, send: Awaited<ReturnType<typeof setup>>['request'] = t.request) {
    t.calls.length = 0
    expect((await send('POST', `/api/feeds/${route}/open`, body('audience'))).status).toBe(200)
    const feed = (await t.deps.db.select().from(feeds).where(eq(feeds.slug, 'audience')))[0]!
    expect((await t.request('POST', `/api/feeds/${feed.id}/close`)).status).toBe(200)
    const events = t.calls.filter((c) => c.port === 'realtime')
    expect(events.map((c) => c.args[0])).toEqual(['rss_feed_open', 'rss_feed_closed'])
    const user = await t.userRow('user')
    return (permissions: Record<string, unknown>) => events.map((c) => (c.args[2] as (user: unknown) => boolean)({ ...user, permissions: { ...user.permissions!, ...permissions } }))
  }

  test('an item feed: a book hidden by tag, a podcast hidden as explicit', async () => {
    const t = await setup()
    const book = await audience(t, `item/${t.ids.book1}`)
    expect([book({}), book(explicitOff), book(tagLimit)]).toEqual([[true, true], [true, true], [false, false]])
    await t.deps.db.update(podcasts).set({ explicit: true })
    const podcast = await audience(t, `item/${t.ids.podcast}`)
    expect([podcast({}), podcast(explicitOff)]).toEqual([[true, true], [false, false]])
  })

  test('a collection feed: one hidden book is enough to be left out', async () => {
    const t = await setup()
    const reaches = await audience(t, `collection/${(await idOf(t)).collection}`)
    expect([reaches({}), reaches(tagLimit), reaches(explicitOff), reaches({ accessAllLibraries: false, librariesAccessible: [] })]).toEqual([[true, true], [false, false], [false, false], [false, false]])
  })

  test('every book with audio counts, also one the feed leaves out because its owner may not open it; one without audio does not', async () => {
    const t = await setup()
    const { collection } = await idOf(t)
    const reaches = await audience(t, `collection/${collection}`, await t.asAdmin(explicitOff)) // the feed holds Book 1 only
    expect([reaches({}), reaches(explicitOff)]).toEqual([[true, true], [false, false]])
    await t.limitAdmin({ accessExplicitContent: true })
    await t.deps.db.update(books).set({ audioFiles: [] }).where(eq(books.explicit, true))
    expect((await audience(t, `collection/${collection}`))(explicitOff)).toEqual([true, true])
  })

  test('the stored feed still describes a hidden book after its owner is deleted or loses access: a restricted user learns nothing of it', async () => {
    for (const change of ['owner deleted', 'owner narrowed']) {
      const t = await setup()
      const { collection } = await idOf(t)
      expect((await (await t.asAdmin())('POST', `/api/feeds/collection/${collection}/open`, body('stale'))).status).toBe(200)
      if (change === 'owner deleted') await t.deps.db.delete(users).where(eq(users.id, (await t.userRow('admin')).id))
      else await t.limitAdmin(explicitOff)
      const read = async () => (await (await t.sendAs('user', 'GET', `/api/collections/${collection}?include=rssfeed`)).json()) as any
      expect([change, (await read()).rssFeed.slug]).toEqual([change, 'stale']) // may open every book
      const user = await t.userRow('user')
      await t.deps.db.update(users).set({ permissions: { ...user.permissions!, ...explicitOff } }).where(eq(users.id, user.id))
      const restricted = await read()
      expect([change, restricted.id, restricted.rssFeed]).toEqual([change, collection, undefined])
      expect(JSON.stringify(restricted)).not.toContain('Book Solo')
      // The same rule for the event of closing it.
      t.calls.length = 0
      const feed = (await t.deps.db.select().from(feeds).where(eq(feeds.slug, 'stale')))[0]!
      expect((await t.request('POST', `/api/feeds/${feed.id}/close`)).status).toBe(200)
      const closed = t.calls.find((c) => c.args[0] === 'rss_feed_closed')!.args[2] as (user: unknown) => boolean
      expect([change, closed(user), closed(await t.userRow('user'))]).toEqual([change, true, false])
    }
  })

  test.each(['removed from the collection', 'taken out of the series', 'audio gone', 'moved', 'deleted'])('a hidden book the stored feed still describes counts until the next rebuild: %s', async (change) => {
    const t = await setup()
    const { collection, series: seriesA } = await idOf(t)
    const solo = (await t.deps.db.select().from(libraryItems).where(eq(libraryItems.id, t.ids.solo)))[0]!
    const inSeries = change === 'taken out of the series'
    const [type, id] = inSeries ? ['series', seriesA] : ['collection', collection]
    if (inSeries) await t.deps.db.insert(bookSeries).values({ id: crypto.randomUUID(), seriesId: seriesA, bookId: solo.mediaId!, sequence: '9', createdAt: new Date() })
    const open = async (slug: string) => expect((await t.request('POST', `/api/feeds/${type}/${id}/open`, body(slug))).status).toBe(200)
    await open('stale')

    if (change === 'removed from the collection') expect((await t.request('DELETE', `/api/collections/${collection}/book/${solo.id}`)).status).toBe(200)
    else if (inSeries) await t.deps.db.delete(bookSeries).where(eq(bookSeries.bookId, solo.mediaId!))
    else if (change === 'audio gone') await t.deps.db.update(books).set({ audioFiles: [] }).where(eq(books.id, solo.mediaId!))
    else {
      await t.deps.db.delete(collectionBooks).where(eq(collectionBooks.bookId, solo.mediaId!))
      if (change === 'moved') await t.deps.db.update(libraryItems).set({ path: '/elsewhere/Solo' }).where(eq(libraryItems.id, solo.id))
      else await t.deps.db.delete(libraryItems).where(eq(libraryItems.id, solo.id))
    }

    const read = async () => (await (await t.sendAs('user', 'GET', `/api/${type === 'series' ? 'series' : 'collections'}/${id}?include=rssfeed`)).json()) as any
    expect((await read()).rssFeed.entityId).toBe(id) // may open every book
    const user = await t.userRow('user')
    await t.deps.db.update(users).set({ permissions: { ...user.permissions!, ...explicitOff } }).where(eq(users.id, user.id))
    const restricted = await read()
    expect([restricted.id, restricted.rssFeed ?? null]).toEqual([id, null])

    // After a rebuild the feed holds nothing of the book any more.
    expect((await t.request('GET', '/feed/stale', undefined, false)).status).toBe(200)
    expect((await read()).rssFeed.entityId).toBe(id)
    expect(JSON.stringify(await read())).not.toContain('Book Solo')
  })

  test('rss_feed_closed follows the stored feed too: a hidden book left the collection, the series, or lost its audio', async () => {
    const t = await setup()
    const { collection, series: seriesA } = await idOf(t)
    const solo = (await t.deps.db.select().from(libraryItems).where(eq(libraryItems.id, t.ids.solo)))[0]!
    const user = await t.userRow('user')
    const closed = async (route: string, change: () => unknown) => {
      expect((await t.request('POST', `/api/feeds/${route}/open`, body('closing'))).status).toBe(200)
      await change()
      t.calls.length = 0
      const feed = (await t.deps.db.select().from(feeds).where(eq(feeds.slug, 'closing')))[0]!
      expect((await t.request('POST', `/api/feeds/${feed.id}/close`)).status).toBe(200)
      const reaches = t.calls.find((c) => c.args[0] === 'rss_feed_closed')!.args[2] as (user: unknown) => boolean
      return [reaches(user), reaches({ ...user, permissions: { ...user.permissions!, ...explicitOff } })]
    }
    await t.deps.db.insert(bookSeries).values({ id: crypto.randomUUID(), seriesId: seriesA, bookId: solo.mediaId!, sequence: '9', createdAt: new Date() })
    expect(await closed(`series/${seriesA}`, () => t.deps.db.delete(bookSeries).where(eq(bookSeries.bookId, solo.mediaId!)))).toEqual([true, false])
    const { audioFiles } = (await t.deps.db.select().from(books).where(eq(books.id, solo.mediaId!)))[0]!
    expect(await closed(`collection/${collection}`, () => t.deps.db.update(books).set({ audioFiles: [] }).where(eq(books.id, solo.mediaId!)))).toEqual([true, false])
    await t.deps.db.update(books).set({ audioFiles }).where(eq(books.id, solo.mediaId!))
    expect(await closed(`collection/${collection}`, () => t.request('DELETE', `/api/collections/${collection}/book/${solo.id}`))).toEqual([true, false])
  })

  test('include=rssfeed on every collection and series route; the answer is that of an entity without a feed', async () => {
    const t = await setup()
    const { collection, series: seriesA } = await idOf(t)
    const items = await t.deps.db.select().from(libraryItems)
    const solo = items.find((item) => item.id === t.ids.solo)!
    const now = new Date()
    await t.deps.db.insert(bookSeries).values({ id: crypto.randomUUID(), seriesId: seriesA, bookId: solo.mediaId!, sequence: '9', createdAt: now })
    await t.deps.db.update(series).set({ createdAt: now }).where(eq(series.id, seriesA)) // recent, for the shelf
    for (const [i, route] of [`collection/${collection}`, `series/${seriesA}`].entries()) expect((await t.request('POST', `/api/feeds/${route}/open`, body(`feed-${i}`))).status).toBe(200)

    const library = `/api/libraries/${solo.libraryId}`
    type Json = any
    const routes: Array<[string, (json: Json) => Json]> = [
      [`/api/collections/${collection}`, (json) => json],
      [`${library}/collections`, (json) => json.results.find((c: Json) => c.id === collection)],
      [`/api/series/${seriesA}`, (json) => json],
      [`${library}/series/${seriesA}`, (json) => json],
      [`${library}/series`, (json) => json.results.find((s: Json) => s.id === seriesA)],
      [`${library}/personalized`, (json) => json.find((shelf: Json) => shelf.id === 'recent-series').entities.find((s: Json) => s.id === seriesA)]
    ]
    const user = await t.userRow('user')
    const setPermissions = (permissions: Record<string, unknown>) => t.deps.db.update(users).set({ permissions: { ...user.permissions!, ...permissions } }).where(eq(users.id, user.id))
    const read = async () => Promise.all(routes.map(async ([url, pick]) => pick(await (await t.sendAs('user', 'GET', `${url}?limit=10&include=rssfeed`)).json())))

    for (const entity of await read()) expect(entity.rssFeed.entityId).toBe(entity.id)
    await setPermissions(explicitOff)
    const restricted = await read()
    for (const [i, entity] of restricted.entries()) expect([routes[i]![0], [collection, seriesA].includes(entity.id), entity.rssFeed ?? null]).toEqual([routes[i]![0], true, null])
    expect(JSON.stringify(restricted)).not.toContain('feed-')
  })
})

describe('open inputs that make legacy throw (getFeedOptionsFromReqOptions assigns preventIndexing in strict mode): the 500 page here', () => {
  test('a truthy primitive metadataDetails on all three open routes, nothing written; an array or object still opens', async () => {
    const t = await setup()
    const { collection, series: seriesA } = await idOf(t)
    const routes = [`/api/feeds/item/${t.ids.book1}/open`, `/api/feeds/collection/${collection}/open`, `/api/feeds/series/${seriesA}/open`]
    const before = await t.feedCount()
    for (const route of routes) for (const metadataDetails of ['x', 5, true]) await isErrorPage(await t.request('POST', route, body('crash-feed', { metadataDetails })))
    expect(await t.feedCount()).toBe(before)
    expect(t.calls.filter((c) => c.port === 'realtime')).toEqual([])
    const opened = await Promise.all(routes.map(async (route, i) => (await t.request('POST', route, body(`ok-${i}`, { metadataDetails: i ? {} : [] }))).status))
    expect(opened).toEqual([200, 200, 200])
  })
})

describe('P2-R39: an admin opens a collection or series feed only in a library they may access (legacy checks only the admin role)', () => {
  test('a library-restricted admin gets 403 for a collection or series in another library, nothing written', async () => {
    const t = await setup()
    const { collection, series: seriesA } = await idOf(t)
    const asAdmin = await t.restrictedAdmin()
    const before = await t.feedCount()
    for (const route of [`/api/feeds/collection/${collection}/open`, `/api/feeds/series/${seriesA}/open`]) expect((await asAdmin('POST', route, body('denied'))).status).toBe(403)
    expect(await t.feedCount()).toBe(before)
    expect(t.calls.filter((c) => c.port === 'realtime')).toEqual([])
  })

  test('the same admin gets 403 for an item in that library (legacy checkCanAccessLibraryItem, parity)', async () => {
    const t = await setup()
    const asAdmin = await t.restrictedAdmin()
    expect((await asAdmin('POST', `/api/feeds/item/${t.ids.book1}/open`, body('denied'))).status).toBe(403)
    expect((await asAdmin('POST', `/api/feeds/item/${t.ids.podcast}/open`, body('allowed'))).status).toBe(200)
  })
})

describe("P2-R41: a collection or series feed holds only the books its owner may open (legacy published every book)", () => {
  const tagLimit = { accessAllTags: false, selectedTagsNotAccessible: true, itemTagsSelected: ['adult'] } // hides Book 1
  const explicitOff = { accessExplicitContent: false } // hides Book Solo
  /** The feed's episode rows and the episode ids its XML links, plus the library item each episode's file belongs to. */
  const feedState = async (t: Awaited<ReturnType<typeof setup>>, slug: string) => {
    const feed = (await t.deps.db.select().from(feeds).where(eq(feeds.slug, slug)))[0]!
    const episodes = await t.deps.db.select().from(feedEpisodes).where(eq(feedEpisodes.feedId, feed.id))
    const items = await t.deps.db.select().from(libraryItems)
    const itemOf = (filePath: string) => items.find((item) => filePath.startsWith(item.path! + '/'))!.id
    const res = await t.request('GET', `/feed/${slug}`, undefined, false)
    expect(res.status).toBe(200)
    const xml = await res.text()
    const linked = [...xml.matchAll(/\/item\/([0-9a-f-]{36})\//g)].map((m) => m[1])
    // Read the rows again: the GET may have rebuilt the feed.
    const after = await t.deps.db.select().from(feedEpisodes).where(eq(feedEpisodes.feedId, feed.id))
    return { items: [...new Set(after.map((ep) => itemOf(ep.filePath!)))].sort(), linked: [...new Set(linked)].sort(), ids: after.map((ep) => ep.id).sort(), before: episodes.length }
  }

  test('a tag-limited admin: Book 1 is left out of the collection feed (rows and XML); Series A (only Book 1) has no audio for them', async () => {
    const t = await setup()
    const { collection, series: seriesA } = await idOf(t)
    const admin = await t.asAdmin(tagLimit)
    expect((await admin('POST', `/api/feeds/collection/${collection}/open`, body('tag-feed'))).status).toBe(200)
    const state = await feedState(t, 'tag-feed')
    expect(state.items).toEqual([t.ids.solo])
    expect(state.linked).toEqual(state.ids)
    const res = await admin('POST', `/api/feeds/series/${seriesA}/open`, body('tag-series'))
    expect([res.status, await res.text()]).toEqual([400, 'Series has no audio tracks'])
  })

  test('an admin without explicit content: Book Solo is left out; a rebuild after the books change keeps it out', async () => {
    const t = await setup()
    const { collection } = await idOf(t)
    const admin = await t.asAdmin(explicitOff)
    expect((await admin('POST', `/api/feeds/collection/${collection}/open`, body('clean-feed'))).status).toBe(200)
    expect((await feedState(t, 'clean-feed')).items).toEqual([t.ids.book1])
    // Both books change: the next GET rebuilds the feed from the collection.
    await t.deps.db.update(libraryItems).set({ updatedAt: new Date(Date.now() + 60_000) })
    const rebuilt = await feedState(t, 'clean-feed')
    expect(rebuilt.items).toEqual([t.ids.book1])
    expect(rebuilt.linked).toEqual(rebuilt.ids)
  })

  test("an unrestricted admin's feed holds both books; when the owner loses explicit access the next GET drops Book Solo", async () => {
    const t = await setup()
    const { collection } = await idOf(t)
    const admin = await t.asAdmin()
    expect((await admin('POST', `/api/feeds/collection/${collection}/open`, body('full-feed'))).status).toBe(200)
    expect((await feedState(t, 'full-feed')).items).toEqual([t.ids.book1, t.ids.solo].sort())
    await t.limitAdmin(explicitOff)
    const rebuilt = await feedState(t, 'full-feed')
    expect(rebuilt.items).toEqual([t.ids.book1])
    expect(rebuilt.linked).toEqual(rebuilt.ids)
  })

  test('a series feed whose owner loses access to its only book: the 500 page, nothing published (legacy kept serving it)', async () => {
    const t = await setup()
    const { series: seriesA } = await idOf(t)
    const admin = await t.asAdmin()
    expect((await admin('POST', `/api/feeds/series/${seriesA}/open`, body('series-feed'))).status).toBe(200)
    await t.limitAdmin(tagLimit)
    await isErrorPage(await t.request('GET', '/feed/series-feed', undefined, false))
  })

  test('a collection feed whose owner is gone holds no books after its rebuild', async () => {
    const t = await setup()
    const { collection } = await idOf(t)
    const admin = await t.asAdmin()
    expect((await admin('POST', `/api/feeds/collection/${collection}/open`, body('orphan-feed'))).status).toBe(200)
    await t.deps.db.update(feeds).set({ userId: null }).where(eq(feeds.slug, 'orphan-feed'))
    const state = await feedState(t, 'orphan-feed')
    expect([state.items, state.linked]).toEqual([[], []])
  })

  test('a permission change that hides one book and reveals another with the same track count: the next GET swaps them', async () => {
    const t = await setup()
    const { collection } = await idOf(t)
    // One track each, and Book Solo untouched since long before the feed was built: neither legacy check would fire.
    const [book1] = await t.deps.db.select().from(books).where(eq(books.title, 'Book 1'))
    await t.deps.db.update(books).set({ audioFiles: book1!.audioFiles!.slice(0, 1) }).where(eq(books.id, book1!.id))
    const old = new Date('2001-01-01T00:00:00.000Z')
    await t.deps.db.update(books).set({ updatedAt: old }).where(eq(books.title, 'Book Solo'))
    await t.deps.db.update(libraryItems).set({ updatedAt: old }).where(eq(libraryItems.id, t.ids.solo))
    const admin = await t.asAdmin(explicitOff)
    expect((await admin('POST', `/api/feeds/collection/${collection}/open`, body('swap-feed'))).status).toBe(200)
    expect((await feedState(t, 'swap-feed')).items).toEqual([t.ids.book1])
    await t.limitAdmin({ accessExplicitContent: true, ...tagLimit })
    const swapped = await feedState(t, 'swap-feed')
    expect([swapped.before, swapped.items]).toEqual([1, [t.ids.solo]])
    expect(swapped.linked).toEqual(swapped.ids)
  })
})

describe('P2-R42: the episode route of a collection or series feed serves only books its owner may open, without a rebuild', () => {
  test('owner loses access: the episode is "not found" (404) with no prior feed GET; an unrestricted owner is served as before', async () => {
    const t = await setup()
    const { collection } = await idOf(t)
    const admin = await t.asAdmin()
    expect((await admin('POST', `/api/feeds/collection/${collection}/open`, body('ep-feed'))).status).toBe(200)
    const feed = (await t.deps.db.select().from(feeds).where(eq(feeds.slug, 'ep-feed')))[0]!
    const rows = await t.deps.db.select().from(feedEpisodes).where(eq(feedEpisodes.feedId, feed.id))
    const [soloItem] = await t.deps.db.select().from(libraryItems).where(eq(libraryItems.id, t.ids.solo))
    const solo = rows.find((ep) => ep.filePath!.startsWith(soloItem!.path! + '/'))!
    const other = rows.find((ep) => ep !== solo)!
    const errors = spyOn(logger, 'error')
    /** GETs the episode; true when the route answered it as a missing episode. */
    const notFound = async (episodeId: string) => {
      errors.mockClear()
      const res = await t.request('GET', `/feed/ep-feed/item/${episodeId}/media.m4b`, undefined, false)
      const missing = errors.mock.calls.some((args) => args[0] === `[RssFeedManager] Feed episode not found ${episodeId}`)
      if (missing) expect(res.status).toBe(404)
      return missing
    }
    expect([await notFound(solo.id), await notFound(other.id)]).toEqual([false, false])
    await t.limitAdmin({ accessExplicitContent: false }) // hides Book Solo
    expect([await notFound(solo.id), await notFound(other.id)]).toEqual([true, false])
    // A single-file item (its path is the file itself) is found too.
    await t.deps.db.update(libraryItems).set({ path: solo.filePath, isFile: true }).where(eq(libraryItems.id, t.ids.solo))
    expect(await notFound(solo.id)).toBe(true)
    // A feed whose owner is gone serves no book.
    await t.deps.db.update(feeds).set({ userId: null }).where(eq(feeds.id, feed.id))
    expect(await notFound(other.id)).toBe(true)
    // No rebuild: the rows are as the open wrote them.
    expect((await t.deps.db.select().from(feedEpisodes).where(eq(feedEpisodes.feedId, feed.id))).map((ep) => ep.id).sort()).toEqual(rows.map((ep) => ep.id).sort())
  })
})

describe('the cover route of a collection or series feed serves only the cover of a book its owner may open, without a rebuild', () => {
  test('owner loses access or is gone: 404; an owner who may open the book, and an item feed, are served as before', async () => {
    const t = await setup()
    const { collection } = await idOf(t)
    const items = await t.deps.db.select().from(libraryItems)
    const solo = items.find((item) => item.id === t.ids.solo)!
    // A cover in the metadata folder, outside the book's own folder.
    const cover = path.join(t.deps.config.metadataPath, 'solo-cover.jpg')
    mkdirSync(path.dirname(cover), { recursive: true })
    writeFileSync(cover, 'cover')
    await t.deps.db.update(books).set({ coverPath: null })
    await t.deps.db.update(books).set({ coverPath: cover }).where(eq(books.id, solo.mediaId!))
    const admin = await t.asAdmin()
    expect((await admin('POST', `/api/feeds/collection/${collection}/open`, body('cover-feed'))).status).toBe(200)
    expect((await admin('POST', `/api/feeds/item/${solo.id}/open`, body('item-feed'))).status).toBe(200)
    const status = async (slug: string) => (await t.request('GET', `/feed/${slug}/cover.jpg`, undefined, false)).status
    expect([await status('cover-feed'), await status('item-feed')]).toEqual([200, 200])
    await t.limitAdmin({ accessExplicitContent: false }) // hides Book Solo
    expect([await status('cover-feed'), await status('item-feed')]).toEqual([404, 200])
    await t.limitAdmin({ accessExplicitContent: true })
    expect(await status('cover-feed')).toBe(200)
    await t.deps.db.update(feeds).set({ userId: null }).where(eq(feeds.slug, 'cover-feed'))
    expect(await status('cover-feed')).toBe(404)
  })
})

describe('feed cover (legacy pipes a read stream and answers 404 when it errors before the headers)', () => {
  test('a missing cover file or a directory: 404, logged with the stream error message', async () => {
    const t = await setup()
    const fixture = (await t.deps.db.select().from(feeds).where(eq(feeds.slug, 'fixture-feed')))[0]!
    const errors = spyOn(logger, 'error')
    const missing = path.join(t.deps.config.metadataPath, 'missing-cover.jpg') // the per-test temp dir
    await t.deps.db.update(feeds).set({ coverPath: missing }).where(eq(feeds.id, fixture.id))
    expect((await t.request('GET', '/feed/fixture-feed/cover.jpg', undefined, false)).status).toBe(404)
    const dir = path.join(path.dirname(missing), 'cover-dir.jpg')
    mkdirSync(dir, { recursive: true })
    await t.deps.db.update(feeds).set({ coverPath: dir }).where(eq(feeds.id, fixture.id))
    expect((await t.request('GET', '/feed/fixture-feed/cover.jpg', undefined, false)).status).toBe(404)
    expect(errors.mock.calls.map((args) => args[0])).toEqual([
      `[RssFeedManager] Error streaming cover image: ENOENT: no such file or directory, open '${missing}'`,
      '[RssFeedManager] Error streaming cover image: EISDIR: illegal operation on a directory, read'
    ])
  })
})

describe('feed reads that make legacy throw (its unhandledRejection handler exits the process): the 500 page here', () => {
  test('a feed whose library item is gone, and a playlist feed (no entity type legacy can check)', async () => {
    const t = await setup()
    const fixture = (await t.deps.db.select().from(feeds).where(eq(feeds.slug, 'fixture-feed')))[0]!
    await t.deps.db.update(feeds).set({ entityId: '00000000-0000-4000-8000-000000000000' }).where(eq(feeds.id, fixture.id))
    await isErrorPage(await t.request('GET', '/feed/fixture-feed', undefined, false))
    await t.deps.db.update(feeds).set({ entityType: 'playlist' }).where(eq(feeds.id, fixture.id))
    await isErrorPage(await t.request('GET', '/feed/fixture-feed', undefined, false))
  })

  test('a series feed whose books have no audio left (legacy reads booksWithTracks[0].libraryItem)', async () => {
    const t = await setup()
    const seriesA = (await t.deps.db.select().from(series).where(eq(series.name, 'Series A')))[0]!.id
    expect((await t.request('POST', `/api/feeds/series/${seriesA}/open`, { serverAddress: 'http://localhost:3333', slug: 'series-feed' })).status).toBe(200)
    const book1 = (await t.deps.db.select().from(books).where(eq(books.title, 'Book 1')))[0]!
    await t.deps.db.update(books).set({ audioFiles: book1.audioFiles!.map((af) => ({ ...af, exclude: true })) }).where(eq(books.id, book1.id))
    await isErrorPage(await t.request('GET', '/feed/series-feed', undefined, false))
    // Nothing was rewritten.
    expect((await t.deps.db.select().from(feeds).where(eq(feeds.slug, 'series-feed')))[0]!.title).toBe('Series A')
  })

  test('a rebuild whose write fails (updateFeedForEntity answers null; legacy calls null.buildXml)', async () => {
    const t = await setup()
    const before = (await t.deps.db.select().from(feeds).where(eq(feeds.slug, 'fixture-feed')))[0]!
    // The fixture feed rebuilds on every GET (its item is newer); make the feed row's update fail.
    t.deps.db.run(sql`CREATE TRIGGER fail_feed_update BEFORE UPDATE ON feeds BEGIN SELECT RAISE(ABORT, 'write failed'); END`)
    expect(await t.deps.areas.collectionsFeeds.feeds.updateFeedForEntity((await t.deps.feeds.findFeedBySlug('fixture-feed'))!)).toBeNull()
    const errors = spyOn(logger, 'error')
    await isErrorPage(await t.request('GET', '/feed/fixture-feed', undefined, false))
    // The route's own catch answers (not app.onError after a null feed reached the XML builder).
    expect(errors.mock.calls.map((args) => args[0])).toContain('[RssFeedManager] Failed to update feed fixture-feed')
    expect((await t.deps.db.select().from(feeds).where(eq(feeds.slug, 'fixture-feed')))[0]!).toEqual(before)
  })
})
