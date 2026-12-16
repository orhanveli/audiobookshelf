import { describe, expect, test } from 'bun:test'
import { and, eq } from 'drizzle-orm'
import { playlistMediaItems, playlists, podcastEpisodes } from '../../src/db/schema'
import { playlistToOldJSONExpanded } from '../../src/serializers/playlist'
import { getPlaylistExpanded, removeMediaItemsFromPlaylists } from '../../src/services/playlist-core'
import { makeApp, useTempDir } from '../auth/helpers'
import { asJson, fixtureItemIds, fixtureJson, fixtureUser } from '../helpers/fixture-items'
import { recordingPorts } from '../helpers/recording-ports'

useTempDir()

async function setup() {
  const { deps } = await makeApp()
  const { ports, calls } = recordingPorts()
  const core = { db: deps.db, ports }
  const clientEmits = () => calls.filter((c) => c.port === 'realtime' && c.method === 'clientEmitter').map((c) => c.args as [string, string, Record<string, unknown>])
  const orderOf = async (playlistId: string) => (await deps.db.select().from(playlistMediaItems).where(eq(playlistMediaItems.playlistId, playlistId)).orderBy(playlistMediaItems.order)).map((r) => [r.mediaItemId, r.order])
  return { deps, core, calls, clientEmits, orderOf }
}

describe('getPlaylistExpanded (legacy getMediaItemsExpandedWithLibraryItem)', () => {
  test('entries by order ASC; a book entry carries its library item with the book, authors and series', async () => {
    const { deps, core } = await setup()
    const row = (await deps.db.select().from(playlists).where(eq(playlists.name, 'Fixture Playlist')))[0]!
    const expanded = await getPlaylistExpanded(core, row)
    expect(expanded.playlistMediaItems.map((e) => e.order)).toEqual([1, 2])
    const first = expanded.playlistMediaItems[0]!
    expect(first.mediaItemType).toBe('book')
    if (first.mediaItemType !== 'book') throw new Error('unreachable')
    expect(first.libraryItem.id).toBe(fixtureItemIds().book1)
    expect('authors' in first.libraryItem.media && first.libraryItem.media.authors.map((a) => a.name)).toEqual(['Author One'])
  })

  test("an episode entry carries the episode and the podcast's library item", async () => {
    const { deps, core } = await setup()
    const row = (await deps.db.select().from(playlists).where(eq(playlists.name, 'Podcast Playlist')))[0]!
    const entry = (await getPlaylistExpanded(core, row)).playlistMediaItems[0]!
    expect(entry.mediaItemType).toBe('podcastEpisode')
    if (entry.mediaItemType !== 'podcastEpisode') throw new Error('unreachable')
    expect(entry.episode.id).toBe(entry.mediaItemId!)
    expect(entry.libraryItem.id).toBe(fixtureItemIds().podcast)
  })
})

describe('removeMediaItemsFromPlaylists (legacy Playlist.removeMediaItemsFromPlaylists)', () => {
  test("removing podcast episode 1 deletes admin's second playlist and records playlist_removed to admin with the (emptied) expanded JSON", async () => {
    const { deps, core, clientEmits } = await setup()
    const podcastId = (await deps.libraryItems.getExpandedById(fixtureItemIds().podcast))!.mediaId!
    const episode = (await deps.db.select().from(podcastEpisodes).where(eq(podcastEpisodes.podcastId, podcastId)))[0]!
    const admin = await fixtureUser(deps, 'admin')
    await removeMediaItemsFromPlaylists(core, [episode.id])
    expect(await deps.db.select().from(playlists).where(eq(playlists.name, 'Podcast Playlist'))).toHaveLength(0)
    expect(clientEmits()).toHaveLength(1)
    const [userId, event, payload] = clientEmits()[0]!
    expect([userId, event]).toEqual([admin.id, 'playlist_removed'])
    // Legacy builds it after the entries are removed and before the playlist is deleted: no items left.
    expect(asJson(payload)).toEqual({ ...fixtureJson('playlist-podcast.json'), items: [] })
  })

  test("removing Book 1 from user's Fixture Playlist records playlist_updated and leaves Book Solo at order 1", async () => {
    const { deps, core, clientEmits, orderOf } = await setup()
    const playlist = (await deps.db.select().from(playlists).where(eq(playlists.name, 'Fixture Playlist')))[0]!
    const book1 = (await deps.libraryItems.getExpandedById(fixtureItemIds().book1))!.mediaId!
    const solo = (await deps.libraryItems.getExpandedById(fixtureItemIds().solo))!.mediaId!
    await removeMediaItemsFromPlaylists(core, [book1])
    expect(await orderOf(playlist.id)).toEqual([[solo, 1]])
    const user = await fixtureUser(deps, 'user')
    expect(clientEmits()).toHaveLength(1)
    const [userId, event, payload] = clientEmits()[0]!
    expect([userId, event]).toEqual([user.id, 'playlist_updated'])
    // What is left: the legacy entry of Book Solo.
    const legacy = fixtureJson('playlist-fixture.json')
    expect(asJson(payload)).toEqual({ ...legacy, items: [legacy.items[1]] })
    // The playlist row is kept.
    expect(await deps.db.select().from(playlists).where(and(eq(playlists.id, playlist.id)))).toHaveLength(1)
  })

  test("P2-R34: the emitted JSON leaves out entries the owner may not access (the row count still decides updated/removed)", async () => {
    const { deps, core, clientEmits, orderOf } = await setup()
    const playlist = (await deps.db.select().from(playlists).where(eq(playlists.name, 'Fixture Playlist')))[0]!
    // `tagged` blocks the `adult` tag, which Book 1 carries.
    const tagged = await fixtureUser(deps, 'tagged')
    await deps.db.update(playlists).set({ userId: tagged.id }).where(eq(playlists.id, playlist.id))
    const book1 = (await deps.libraryItems.getExpandedById(fixtureItemIds().book1))!.mediaId!
    const solo = (await deps.libraryItems.getExpandedById(fixtureItemIds().solo))!.mediaId!
    await removeMediaItemsFromPlaylists(core, [solo])
    expect(await orderOf(playlist.id)).toEqual([[book1, 1]])
    expect(clientEmits()).toHaveLength(1)
    const [userId, event, payload] = clientEmits()[0]!
    expect([userId, event]).toEqual([tagged.id, 'playlist_updated'])
    expect((payload as { items: unknown[] }).items).toEqual([])
  })

  test('an id in no playlist, or no ids: nothing happens', async () => {
    const { deps, core, calls } = await setup()
    await removeMediaItemsFromPlaylists(core, ['nope'])
    await removeMediaItemsFromPlaylists(core, [])
    expect(calls).toEqual([])
    expect(await deps.db.select().from(playlistMediaItems)).toHaveLength(3)
  })

  test('one playlist holding two removed items is emitted once, left empty and deleted', async () => {
    const { deps, core, clientEmits } = await setup()
    const playlist = (await deps.db.select().from(playlists).where(eq(playlists.name, 'Fixture Playlist')))[0]!
    const mediaIds = (await deps.db.select().from(playlistMediaItems).where(eq(playlistMediaItems.playlistId, playlist.id))).map((r) => r.mediaItemId!)
    await removeMediaItemsFromPlaylists(core, mediaIds)
    expect(clientEmits().map(([, event]) => event)).toEqual(['playlist_removed'])
    expect(await deps.db.select().from(playlists).where(eq(playlists.id, playlist.id))).toHaveLength(0)
  })

  test('the expanded JSON of a removal equals playlistToOldJSONExpanded of the loaded playlist', async () => {
    const { deps, core } = await setup()
    const row = (await deps.db.select().from(playlists).where(eq(playlists.name, 'Podcast Playlist')))[0]!
    expect(asJson(playlistToOldJSONExpanded(await getPlaylistExpanded(core, row)))).toEqual(fixtureJson('playlist-podcast.json'))
  })
})
