import { describe, expect, spyOn, test } from 'bun:test'
import { asc, eq } from 'drizzle-orm'
import { FIXTURE_USERS } from '../../../contract/fixtures/users'
import { collectionBooks, collections, feeds, libraries, users } from '../../src/db/schema'
import { feedToOldJSONMinified } from '../../src/serializers/feed'
import { BASE, makeApp, post, useTempDir } from '../auth/helpers'
import { fixtureItemIds } from '../helpers/fixture-items'
import { recordingPorts } from '../helpers/recording-ports'

useTempDir()

type Username = keyof typeof FIXTURE_USERS

async function setup() {
  const { ports, calls } = recordingPorts()
  const { app, deps } = await makeApp({ ports })
  const tokens = new Map<Username, string>()
  const tokenOf = async (username: Username) => {
    if (!tokens.has(username)) tokens.set(username, ((await (await post(app, '/login', FIXTURE_USERS[username])).json()) as any).user.accessToken)
    return tokens.get(username)!
  }
  const request = async (username: Username, method: string, path: string, body?: unknown) =>
    app.request(`${BASE}/api${path}`, {
      method,
      headers: { authorization: `Bearer ${await tokenOf(username)}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body)
    })
  const collectionId = async (name: string) => (await deps.db.select().from(collections).where(eq(collections.name, name)))[0]!.id
  const userId = async (username: Username) => (await deps.db.select().from(users).where(eq(users.username, username)))[0]!.id
  const realtime = () => calls.filter((c) => c.port === 'realtime')
  const setPermissions = async (username: Username, change: object) => {
    const user = (await deps.db.select().from(users).where(eq(users.username, username)))[0]!
    await deps.db.update(users).set({ permissions: { ...user.permissions!, ...change } }).where(eq(users.id, user.id))
  }
  return { deps, calls, request, collectionId, userId, realtime, setPermissions, fixture: await collectionId('Fixture Collection'), empty: await collectionId('Empty Collection'), ids: fixtureItemIds() }
}

const isErrorPage = async (res: Response) => {
  expect(res.status).toBe(500)
  expect(await res.text()).toContain('<pre>Internal Server Error</pre>')
}

describe('collection socket events (legacy SocketAuthority.clientEmitter to the acting user)', () => {
  test('create emits collection_added with the response body', async () => {
    const t = await setup()
    const libraryId = (await t.deps.db.select().from(libraries).where(eq(libraries.mediaType, 'book')))[0]!.id
    const res = await t.request('admin', 'POST', '/collections', { name: 'New', libraryId, books: [t.ids.book1] })
    const body = await res.json()
    expect(t.realtime()).toEqual([{ port: 'realtime', method: 'clientEmitter', args: [await t.userId('admin'), 'collection_added', body] }])
  })

  test('update, add, remove and batch writes emit collection_updated; writes that change nothing emit nothing', async () => {
    const t = await setup()
    const admin = await t.userId('admin')
    const expectUpdated = async (res: Response) => {
      expect(res.status).toBe(200)
      expect(t.realtime()).toEqual([{ port: 'realtime', method: 'clientEmitter', args: [admin, 'collection_updated', await res.json()] }])
      t.calls.length = 0
    }
    await expectUpdated(await t.request('admin', 'PATCH', `/collections/${t.fixture}`, { name: 'Renamed' }))
    await expectUpdated(await t.request('admin', 'POST', `/collections/${t.empty}/book`, { id: t.ids.ebook }))
    await expectUpdated(await t.request('admin', 'DELETE', `/collections/${t.empty}/book/${t.ids.ebook}`))
    await expectUpdated(await t.request('admin', 'POST', `/collections/${t.empty}/batch/add`, { books: [t.ids.ebook] }))
    await expectUpdated(await t.request('admin', 'POST', `/collections/${t.empty}/batch/remove`, { books: [t.ids.ebook] }))

    for (const [method, path, body] of [
      ['PATCH', `/collections/${t.fixture}`, { name: 'Renamed' }],
      ['PATCH', `/collections/${t.fixture}`, { books: [t.ids.book1, t.ids.solo] }],
      ['DELETE', `/collections/${t.empty}/book/${t.ids.solo}`, undefined],
      ['POST', `/collections/${t.fixture}/batch/add`, { books: [t.ids.book1] }],
      ['POST', `/collections/${t.empty}/batch/remove`, { books: [t.ids.book1] }]
    ] as const) {
      expect((await t.request('admin', method, path, body)).status).toBe(200)
    }
    expect(t.realtime()).toHaveLength(0)
  })

  test('no event when the acting user may see none of the books (the body is null)', async () => {
    const t = await setup()
    await t.setPermissions('tagged', { update: true })
    const res = await t.request('tagged', 'PATCH', `/collections/${t.fixture}`, { name: 'Renamed' })
    expect(await res.text()).toBe('null')
    expect(t.realtime()).toHaveLength(0)
  })

  test('delete emits collection_removed, and rss_feed_closed through FeedCore when the collection has a feed', async () => {
    const t = await setup()
    const feed = (await t.deps.db.select().from(feeds))[0]!
    await t.deps.db.update(feeds).set({ entityType: 'collection', entityId: t.fixture }).where(eq(feeds.id, feed.id))
    const before = (await (await t.request('root', 'GET', `/collections/${t.fixture}`)).json()) as object
    const res = await t.request('root', 'DELETE', `/collections/${t.fixture}`)
    expect(res.status).toBe(200)
    expect(await res.text()).toBe('OK')
    const events = t.realtime()
    expect(events.map((e) => [e.method, (e.args as unknown[])[e.method === 'emitter' ? 0 : 1]])).toEqual([
      ['emitter', 'rss_feed_closed'],
      ['clientEmitter', 'collection_removed']
    ])
    expect(events[0]!.args[1]).toEqual(feedToOldJSONMinified({ ...feed, entityType: 'collection', entityId: t.fixture }))
    expect(events[1]!.args).toEqual([await t.userId('root'), 'collection_removed', before])
    expect(await t.deps.db.select().from(feeds)).toHaveLength(0)
    expect(await t.deps.db.select().from(collectionBooks).where(eq(collectionBooks.collectionId, t.fixture))).toHaveLength(0)
  })
})

describe('collection reads and writes the fixture actors cannot reach', () => {
  test('restricted: a collection in a library the user cannot access is a 404, and is left out of the list', async () => {
    const t = await setup()
    const podcastLibrary = (await t.deps.db.select().from(libraries).where(eq(libraries.mediaType, 'podcast')))[0]!.id
    await t.deps.db.update(collections).set({ libraryId: podcastLibrary }).where(eq(collections.id, t.empty))
    const res = await t.request('restricted', 'GET', `/collections/${t.empty}`)
    expect(res.status).toBe(404)
    expect(await res.text()).toBe('Collection not found')
    const list = (await (await t.request('restricted', 'GET', '/collections')).json()) as any
    expect(list.collections.map((c: any) => c.id)).toEqual([t.fixture])
  })

  test('create in a library the user cannot access: 403', async () => {
    const t = await setup()
    await t.setPermissions('restricted', { update: true })
    const podcastLibrary = (await t.deps.db.select().from(libraries).where(eq(libraries.mediaType, 'podcast')))[0]!.id
    const res = await t.request('restricted', 'POST', '/collections', { name: 'New', libraryId: podcastLibrary, books: [t.ids.podcast] })
    expect(res.status).toBe(403)
    expect(await res.text()).toBe('Forbidden')
  })

  test('fixed: an allow-list user does not see an untagged book of a collection (legacy showed it)', async () => {
    const t = await setup()
    // Allow-list of `adult` with explicit content: Book 1 carries the tag, Book Solo has none.
    await t.setPermissions('tagged', { selectedTagsNotAccessible: false, accessExplicitContent: true })
    const one = (await (await t.request('tagged', 'GET', `/collections/${t.fixture}`)).json()) as any
    expect(one.books.map((b: any) => b.id)).toEqual([t.ids.book1])
    const list = (await (await t.request('tagged', 'GET', '/collections')).json()) as any
    expect(list.collections.find((c: any) => c.id === t.fixture).books.map((b: any) => b.id)).toEqual([t.ids.book1])
  })

  test('include=rssfeed adds the collection feed as rssFeed (episodes not loaded)', async () => {
    const t = await setup()
    const feed = (await t.deps.db.select().from(feeds))[0]!
    await t.deps.db.update(feeds).set({ entityType: 'collection', entityId: t.fixture }).where(eq(feeds.id, feed.id))
    const one = (await (await t.request('user', 'GET', `/collections/${t.fixture}?include=rssfeed`)).json()) as any
    expect(Object.keys(one).at(-1)).toBe('rssFeed')
    expect(one.rssFeed.id).toBe(feed.id)
    expect(one.rssFeed.episodes).toEqual([])
    const books = (await t.deps.db.select().from(libraries).where(eq(libraries.mediaType, 'book')))[0]!.id
    const list = (await (await t.request('user', 'GET', `/libraries/${books}/collections?include=rssfeed`)).json()) as any
    expect(list.results.find((c: any) => c.id === t.fixture).rssFeed.id).toBe(feed.id)
    expect(list.results.find((c: any) => c.id === t.empty).rssFeed).toBeUndefined()
  })
})

describe('inputs that make legacy throw (its unhandledRejection handler exits the process): the 500 page here', () => {
  test('an array or object include', async () => {
    const t = await setup()
    const books = (await t.deps.db.select().from(libraries).where(eq(libraries.mediaType, 'book')))[0]!.id
    await isErrorPage(await t.request('user', 'GET', `/collections/${t.fixture}?include=a&include=b`))
    await isErrorPage(await t.request('user', 'GET', `/libraries/${books}/collections?include[x]=1`))
  })

  test('a truthy non-array books in create, batch add and batch remove', async () => {
    const t = await setup()
    const libraryId = (await t.deps.db.select().from(libraries).where(eq(libraries.mediaType, 'book')))[0]!.id
    await isErrorPage(await t.request('admin', 'POST', '/collections', { name: 'New', libraryId, books: 'x' }))
    await isErrorPage(await t.request('admin', 'POST', `/collections/${t.empty}/batch/add`, { books: { a: 1 } }))
    await isErrorPage(await t.request('admin', 'POST', `/collections/${t.empty}/batch/remove`, { books: 5 }))
    expect(await t.deps.db.select().from(collections)).toHaveLength(2)
  })

  test('a non-array books in update of a collection with two books or more (the name is written first, like legacy)', async () => {
    const t = await setup()
    await isErrorPage(await t.request('admin', 'PATCH', `/collections/${t.fixture}`, { name: 'Renamed', books: 'ab' }))
    expect((await t.deps.db.select().from(collections).where(eq(collections.id, t.fixture)))[0]!.name).toBe('Renamed')
    // One book: legacy's sort never calls the comparator, so it goes through.
    expect((await t.request('admin', 'POST', `/collections/${t.empty}/book`, { id: t.ids.ebook })).status).toBe(200)
    expect((await t.request('admin', 'PATCH', `/collections/${t.empty}`, { books: 'ab' })).status).toBe(200)
  })

  test('a podcast item in batch remove of a collection with books, before anything is written', async () => {
    const t = await setup()
    await isErrorPage(await t.request('admin', 'POST', `/collections/${t.fixture}/batch/remove`, { books: [t.ids.podcast] }))
    const rows = await t.deps.db.select().from(collectionBooks).where(eq(collectionBooks.collectionId, t.fixture)).orderBy(asc(collectionBooks.order))
    expect(rows).toHaveLength(2)
    // A collection without books never reads `li.media`.
    expect((await t.request('admin', 'POST', `/collections/${t.empty}/batch/remove`, { books: [t.ids.podcast] })).status).toBe(200)
  })
  test('an object or array description in update (Sequelize validation), before anything is written', async () => {
    const t = await setup()
    const row = async () => (await t.deps.db.select().from(collections).where(eq(collections.id, t.fixture)))[0]!
    const before = await row()
    // The guard answers before the update: without it bun:sqlite's bind error gives the same page, so pin that nothing reaches the write.
    const update = spyOn(t.deps.areas.collectionsFeeds.collections, 'update')
    for (const description of [{ a: 1 }, [1, 2]]) {
      await isErrorPage(await t.request('admin', 'PATCH', `/collections/${t.fixture}`, { name: 'Renamed', description }))
    }
    expect(update).not.toHaveBeenCalled()
    update.mockRestore()
    expect(await row()).toEqual(before)
    expect(t.realtime()).toHaveLength(0)
  })

  test('a boolean, array or object book id (findByPk refuses it); an object libraryId in create', async () => {
    const t = await setup()
    for (const id of [true, [t.ids.ebook], { a: 1 }]) await isErrorPage(await t.request('admin', 'POST', `/collections/${t.empty}/book`, { id }))
    await isErrorPage(await t.request('admin', 'POST', '/collections', { name: 'Nope', libraryId: { a: 1 }, books: [t.ids.book1] }))
    expect(await t.deps.db.select().from(collectionBooks).where(eq(collectionBooks.collectionId, t.empty))).toHaveLength(0)
    expect(await t.deps.db.select().from(collections)).toHaveLength(2)
  })
})
