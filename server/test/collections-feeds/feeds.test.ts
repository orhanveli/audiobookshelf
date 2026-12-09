import { describe, expect, test } from 'bun:test'
import { eq } from 'drizzle-orm'
import { FIXTURE_USERS } from '../../../contract/fixtures/users'
import { books, feeds, series, users } from '../../src/db/schema'
import { feedToOldJSONMinified } from '../../src/serializers/feed'
import { BASE, makeApp, post, useTempDir } from '../auth/helpers'
import { fixtureItemIds } from '../helpers/fixture-items'
import { recordingPorts } from '../helpers/recording-ports'

useTempDir()

async function setup() {
  const { ports, calls } = recordingPorts()
  const { app, deps } = await makeApp({ ports })
  const token = ((await (await post(app, '/login', FIXTURE_USERS.root)).json()) as any).user.accessToken as string
  const request = (method: string, path: string, body?: unknown, auth = true) =>
    app.request(`${BASE}${path}`, {
      method,
      headers: { ...(auth ? { authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body)
    })
  const userRow = async (username: string) => (await deps.db.select().from(users).where(eq(users.username, username)))[0]!
  return { deps, calls, request, userRow, ids: fixtureItemIds() }
}

const isErrorPage = async (res: Response) => {
  expect(res.status).toBe(500)
  expect(await res.text()).toContain('<pre>Internal Server Error</pre>')
}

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
})
