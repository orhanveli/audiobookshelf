import { describe, expect, test } from 'bun:test'
import { eq } from 'drizzle-orm'
import { playlists } from '../../src/db/schema'
import { playlistToOldJSON, playlistToOldJSONExpanded } from '../../src/serializers/playlist'
import { getPlaylistExpanded } from '../../src/services/playlist-core'
import { makeApp, useTempDir } from '../auth/helpers'
import { asJson, fixtureJson } from '../helpers/fixture-items'

useTempDir()

// Key lists copied from legacy models/Playlist.js toOldJSON / toOldJSONExpanded (`items` is added last).
const KEYS = ['id', 'name', 'libraryId', 'userId', 'description', 'lastUpdate', 'createdAt']
const BOOK_ENTRY_KEYS = ['libraryItemId', 'libraryItem']
const EPISODE_ENTRY_KEYS = ['episodeId', 'episode', 'libraryItemId', 'libraryItem']

async function load(name: string) {
  const { deps } = await makeApp()
  const row = (await deps.db.select().from(playlists).where(eq(playlists.name, name)))[0]!
  return { deps, row, expanded: await getPlaylistExpanded(deps, row) }
}

describe('playlistToOldJSON (legacy Playlist.toOldJSON)', () => {
  test('keys in legacy order; dates are epoch ms', async () => {
    const { row } = await load('Fixture Playlist')
    const json = playlistToOldJSON(row)
    expect(Object.keys(json)).toEqual(KEYS)
    expect(json).toMatchObject({ id: row.id, name: 'Fixture Playlist', libraryId: row.libraryId, userId: row.userId, lastUpdate: row.updatedAt.valueOf(), createdAt: row.createdAt.valueOf() })
  })
})

describe('playlistToOldJSONExpanded (legacy Playlist.toOldJSONExpanded)', () => {
  test('book entries: keys in legacy order', async () => {
    const { expanded } = await load('Fixture Playlist')
    const json = playlistToOldJSONExpanded(expanded)
    expect(Object.keys(json)).toEqual([...KEYS, 'items'])
    expect(json.items).toHaveLength(2)
    for (const item of json.items) expect(Object.keys(item)).toEqual(BOOK_ENTRY_KEYS)
  })

  test('episode entries: keys in legacy order, the library item is minified', async () => {
    const { expanded } = await load('Podcast Playlist')
    const json = playlistToOldJSONExpanded(expanded)
    expect(json.items).toHaveLength(1)
    const [entry] = json.items as Array<Record<string, any>>
    expect(Object.keys(entry!)).toEqual(EPISODE_ENTRY_KEYS)
    expect(entry!.libraryItem).not.toHaveProperty('libraryFiles')
    expect(entry!.libraryItem.media.numEpisodes).toBe(0)
  })

  test("values equal legacy's GET /api/playlists/:id for Fixture Playlist", async () => {
    const { expanded } = await load('Fixture Playlist')
    expect(asJson(playlistToOldJSONExpanded(expanded))).toEqual(fixtureJson('playlist-fixture.json'))
  })

  test("values equal legacy's GET /api/playlists/:id for Podcast Playlist (episode entry)", async () => {
    const { expanded } = await load('Podcast Playlist')
    expect(asJson(playlistToOldJSONExpanded(expanded))).toEqual(fixtureJson('playlist-podcast.json'))
  })
})
