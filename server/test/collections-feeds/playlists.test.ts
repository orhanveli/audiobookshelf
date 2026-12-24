import { describe, expect, test } from 'bun:test'
import { eq } from 'drizzle-orm'
import { FIXTURE_USERS } from '../../../contract/fixtures/users'
import { collections, libraries, playlistMediaItems, playlists, podcastEpisodes, users } from '../../src/db/schema'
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
  const one = async <T>(rows: Promise<T[]>) => (await rows)[0]!
  const userId = async (username: Username) => (await one(deps.db.select().from(users).where(eq(users.username, username)))).id
  const libraryId = async (mediaType: string) => (await one(deps.db.select().from(libraries).where(eq(libraries.mediaType, mediaType)))).id
  const playlistId = async (name: string) => (await one(deps.db.select().from(playlists).where(eq(playlists.name, name)))).id
  const episodeId = async (title: string) => (await one(deps.db.select().from(podcastEpisodes).where(eq(podcastEpisodes.title, title)))).id
  const realtime = () => calls.filter((c) => c.port === 'realtime')
  return { deps, calls, request, userId, libraryId, playlistId, episodeId, realtime, ids: fixtureItemIds() }
}

const isErrorPage = async (res: Response) => {
  expect(res.status).toBe(500)
  expect(await res.text()).toContain('<pre>Internal Server Error</pre>')
}

// Upstream #4824: legacy ignores a falsy description.
test('PATCH clears the description with null or an empty string and keeps it when the body has none', async () => {
  const t = await setup()
  const id = await t.playlistId('Fixture Playlist')
  const patch = async (body: object) => ((await (await t.request('user', 'PATCH', `/playlists/${id}`, body)).json()) as any).description
  for (const cleared of [null, '']) {
    expect(await patch({ description: 'Text' })).toBe('Text')
    expect(await patch({ name: 'Renamed' })).toBe('Text')
    expect(await patch({ description: cleared })).toBeNull()
    expect((await t.deps.db.select().from(playlists).where(eq(playlists.id, id)))[0]!.description).toBeNull()
  }
})

describe('playlist socket events (legacy SocketAuthority.clientEmitter to the owner)', () => {
  test('removing an item emits playlist_updated; removing the last one deletes the playlist and emits playlist_removed', async () => {
    const t = await setup()
    const id = await t.playlistId('Fixture Playlist') // `user`'s: Book 1, Book Solo
    const owner = await t.userId('user')

    let res = await t.request('user', 'DELETE', `/playlists/${id}/item/${t.ids.book1}`)
    expect(t.realtime()).toEqual([{ port: 'realtime', method: 'clientEmitter', args: [owner, 'playlist_updated', await res.json()] }])
    t.calls.length = 0

    res = await t.request('user', 'DELETE', `/playlists/${id}/item/${t.ids.solo}`)
    const body = (await res.json()) as any
    expect(body.items).toEqual([])
    expect(t.realtime()).toEqual([{ port: 'realtime', method: 'clientEmitter', args: [owner, 'playlist_removed', body] }])
    expect(await t.deps.db.select().from(playlists).where(eq(playlists.id, id))).toHaveLength(0)
  })

  test('batch remove: playlist_updated, then playlist_removed for the last entries; nothing when nothing matched', async () => {
    const t = await setup()
    const id = await t.playlistId('Fixture Playlist')
    const owner = await t.userId('user')
    await t.request('user', 'POST', `/playlists/${id}/batch/remove`, { items: [{ libraryItemId: t.ids.ebook }] })
    expect(t.realtime()).toHaveLength(0)
    let res = await t.request('user', 'POST', `/playlists/${id}/batch/remove`, { items: [{ libraryItemId: t.ids.book1 }] })
    expect(t.realtime()).toEqual([{ port: 'realtime', method: 'clientEmitter', args: [owner, 'playlist_updated', await res.json()] }])
    t.calls.length = 0
    res = await t.request('user', 'POST', `/playlists/${id}/batch/remove`, { items: [{ libraryItemId: t.ids.solo }] })
    expect(t.realtime()).toEqual([{ port: 'realtime', method: 'clientEmitter', args: [owner, 'playlist_removed', await res.json()] }])
  })

  test('create and create-from-collection emit playlist_added, delete emits playlist_removed, add and reorder emit playlist_updated', async () => {
    const t = await setup()
    const owner = await t.userId('user')
    const lastEvent = () => {
      const events = t.realtime()
      expect(events).toHaveLength(1)
      t.calls.length = 0
      return events[0]!.args as [string, string, unknown]
    }
    let res = await t.request('user', 'POST', '/playlists', { name: 'New', libraryId: await t.libraryId('book'), items: [{ libraryItemId: t.ids.ebook }] })
    const created = (await res.json()) as any
    expect(lastEvent()).toEqual([owner, 'playlist_added', created])

    const collectionId = (await t.deps.db.select().from(collections).where(eq(collections.name, 'Fixture Collection')))[0]!.id
    res = await t.request('user', 'POST', `/playlists/collection/${collectionId}`)
    expect(lastEvent()).toEqual([owner, 'playlist_added', await res.json()])

    res = await t.request('user', 'POST', `/playlists/${created.id}/item`, { libraryItemId: t.ids.book1 })
    expect(lastEvent()).toEqual([owner, 'playlist_updated', await res.json()])
    res = await t.request('user', 'PATCH', `/playlists/${created.id}`, { items: [{ libraryItemId: t.ids.book1 }, { libraryItemId: t.ids.ebook }] })
    expect(lastEvent()).toEqual([owner, 'playlist_updated', await res.json()])
    // Nothing changed: no event.
    await t.request('user', 'PATCH', `/playlists/${created.id}`, { name: 'New' })
    expect(t.realtime()).toHaveLength(0)

    const before = await (await t.request('user', 'GET', `/playlists/${created.id}`)).json()
    res = await t.request('user', 'DELETE', `/playlists/${created.id}`)
    expect(await res.text()).toBe('OK')
    expect(lastEvent()).toEqual([owner, 'playlist_removed', before])
    expect(await t.deps.db.select().from(playlistMediaItems).where(eq(playlistMediaItems.playlistId, created.id))).toHaveLength(0)
  })
})

describe('fixed: entries the owner may not access are left out (legacy showed every entry)', () => {
  async function taggedPlaylist() {
    const t = await setup()
    // `tagged` (tag `adult` blocked) can put Book 1 (tagged `adult`) into a playlist: legacy only checks the library.
    const res = await t.request('tagged', 'POST', '/playlists', { name: 'Mine', libraryId: await t.libraryId('book'), items: [{ libraryItemId: t.ids.book1 }, { libraryItemId: t.ids.ebook }] })
    expect(res.status).toBe(200)
    return { t, created: (await res.json()) as any }
  }

  test('create, get, both lists and the socket payload hide the entry; the row is still written', async () => {
    const { t, created } = await taggedPlaylist()
    expect(created.items.map((i: any) => i.libraryItemId)).toEqual([t.ids.ebook])
    expect((t.realtime()[0]!.args as any[])[2]).toEqual(created)
    expect(await t.deps.db.select().from(playlistMediaItems).where(eq(playlistMediaItems.playlistId, created.id))).toHaveLength(2)
    expect(((await (await t.request('tagged', 'GET', `/playlists/${created.id}`)).json()) as any).items.map((i: any) => i.libraryItemId)).toEqual([t.ids.ebook])
    expect(((await (await t.request('tagged', 'GET', '/playlists')).json()) as any).playlists[0].items).toHaveLength(1)
    expect(((await (await t.request('tagged', 'GET', `/libraries/${await t.libraryId('book')}/playlists`)).json()) as any).results[0].items).toHaveLength(1)
  })

  test('add item and batch add do not push a hidden item into the response', async () => {
    const t = await setup()
    const res = await t.request('tagged', 'POST', '/playlists', { name: 'Mine', libraryId: await t.libraryId('book'), items: [{ libraryItemId: t.ids.ebook }] })
    const id = ((await res.json()) as any).id
    expect(((await (await t.request('tagged', 'POST', `/playlists/${id}/item`, { libraryItemId: t.ids.book1 })).json()) as any).items).toHaveLength(1)
    expect(((await (await t.request('tagged', 'POST', `/playlists/${id}/batch/add`, { items: [{ libraryItemId: t.ids.solo }] })).json()) as any).items).toHaveLength(1)
    expect(await t.deps.db.select().from(playlistMediaItems).where(eq(playlistMediaItems.playlistId, id))).toHaveLength(3)
  })

  test('removing the last visible entry keeps a playlist that still holds hidden entries', async () => {
    const { t, created } = await taggedPlaylist()
    const res = await t.request('tagged', 'DELETE', `/playlists/${created.id}/item/${t.ids.ebook}`)
    expect(((await res.json()) as any).items).toEqual([])
    expect(await t.deps.db.select().from(playlists).where(eq(playlists.id, created.id))).toHaveLength(1)
    expect((t.realtime().at(-1)!.args as any[])[1]).toBe('playlist_updated')
  })
})

describe('inputs that make legacy throw (its unhandledRejection handler exits the process): the 500 page here', () => {
  test('create with a non-array items or a null entry; update with a null entry', async () => {
    const t = await setup()
    const libraryId = await t.libraryId('book')
    await isErrorPage(await t.request('user', 'POST', '/playlists', { name: 'New', libraryId, items: 'x' }))
    await isErrorPage(await t.request('user', 'POST', '/playlists', { name: 'New', libraryId, items: [{ libraryItemId: t.ids.book1 }, null] }))
    await isErrorPage(await t.request('user', 'PATCH', `/playlists/${await t.playlistId('Fixture Playlist')}`, { items: [null] }))
    expect(await t.deps.db.select().from(playlists)).toHaveLength(2)
  })

  test('batch add of a book with an episodeId, or of an episode that is not the item\'s, before anything is written', async () => {
    const t = await setup()
    const bookPlaylist = await t.playlistId('Fixture Playlist')
    await isErrorPage(await t.request('user', 'POST', `/playlists/${bookPlaylist}/batch/add`, { items: [{ libraryItemId: t.ids.ebook, episodeId: 'nope' }] }))
    const podcastPlaylist = await t.playlistId('Podcast Playlist')
    await isErrorPage(await t.request('admin', 'POST', `/playlists/${podcastPlaylist}/batch/add`, { items: [{ libraryItemId: t.ids.podcast, episodeId: 'nope' }] }))
    expect(await t.deps.db.select().from(playlistMediaItems)).toHaveLength(3)
    // An episode already in the playlist is skipped before the lookup, as in legacy.
    const res = await t.request('admin', 'POST', `/playlists/${podcastPlaylist}/batch/add`, { items: [{ libraryItemId: t.ids.podcast, episodeId: await t.episodeId('Episode One') }] })
    expect(res.status).toBe(200)
  })

  test('add item without episodeId to a playlist holding an episode entry (checkHasMediaItem reads the entry\'s libraryItem)', async () => {
    const t = await setup()
    const id = await t.playlistId('Fixture Playlist') // books library: Book 1, Book Solo
    await t.deps.db.insert(playlistMediaItems).values({ id: crypto.randomUUID(), mediaItemId: await t.episodeId('Episode One'), mediaItemType: 'podcastEpisode', order: 3, createdAt: new Date(), playlistId: id })
    await isErrorPage(await t.request('user', 'POST', `/playlists/${id}/item`, { libraryItemId: t.ids.ebook }))
    expect(await t.deps.db.select().from(playlistMediaItems).where(eq(playlistMediaItems.playlistId, id))).toHaveLength(3)
  })
})

describe('id inputs that make legacy throw before anything is written', () => {
  test('a boolean, array or object libraryItemId in add item; an object libraryId in create', async () => {
    const t = await setup()
    const id = await t.playlistId('Fixture Playlist')
    for (const libraryItemId of [true, [t.ids.ebook], { a: 1 }]) await isErrorPage(await t.request('user', 'POST', `/playlists/${id}/item`, { libraryItemId }))
    await isErrorPage(await t.request('user', 'POST', '/playlists', { name: 'Nope', libraryId: { a: 1 }, items: [{ libraryItemId: t.ids.ebook }] }))
    expect(await t.deps.db.select().from(playlistMediaItems)).toHaveLength(3)
    expect(await t.deps.db.select().from(playlists)).toHaveLength(2)
  })
})

describe('playlist reads the fixture actors cannot reach', () => {
  test('the owner, after losing access to the library: 404', async () => {
    const t = await setup()
    const id = await t.playlistId('Fixture Playlist')
    const user = (await t.deps.db.select().from(users).where(eq(users.username, 'user')))[0]!
    await t.deps.db.update(users).set({ permissions: { ...user.permissions!, accessAllLibraries: false, librariesAccessible: [] } }).where(eq(users.id, user.id))
    const res = await t.request('user', 'GET', `/playlists/${id}`)
    expect(res.status).toBe(404)
    expect(await res.text()).toBe('Playlist not found')
    expect(((await (await t.request('user', 'GET', '/playlists')).json()) as any).playlists).toEqual([])
  })

  test('create from a collection in a library the user cannot access: 404 Collection not found, nothing written', async () => {
    const t = await setup()
    const collection = (await t.deps.db.select().from(collections).where(eq(collections.name, 'Fixture Collection')))[0]!
    await t.deps.db.update(collections).set({ libraryId: await t.libraryId('podcast') }).where(eq(collections.id, collection.id))
    const res = await t.request('restricted', 'POST', `/playlists/collection/${collection.id}`)
    expect(res.status).toBe(404)
    expect(await res.text()).toBe('Collection not found')
    expect(await t.deps.db.select().from(playlists)).toHaveLength(2)
  })
})
