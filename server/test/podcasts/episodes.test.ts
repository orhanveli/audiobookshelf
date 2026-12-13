import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { eq } from 'drizzle-orm'
import { libraryItems, playlistMediaItems, playlists, podcastEpisodes, podcasts, users } from '../../src/db/schema'
import type { LibraryItemExpanded, PodcastExpanded } from '../../src/services/library-items'
import { buildEpisodeUpdatePayload, buildEpisodeZipFileEntries, validateEpisodeBatchEntries, type ResolvedEpisode } from '../../src/services/podcasts/episodes'
import { PODCAST_FEED_XML } from '../../../contract/stubs/podcasts'
import { BASE, login, makeApp, post, useTempDir } from '../auth/helpers'
import { recordingPorts } from '../helpers/recording-ports'

useTempDir()

/** App on the fixture with recording ports; `as(name)` sends requests with that user's token. */
async function setup(env?: Record<string, string>) {
  const rec = recordingPorts()
  const { app, deps } = await makeApp({ ports: rec.ports, env })
  const item = (await deps.db.select().from(libraryItems).where(eq(libraryItems.mediaType, 'podcast')))[0]!
  const ep1 = (await deps.db.select().from(podcastEpisodes).where(eq(podcastEpisodes.title, 'Episode One')))[0]!
  const as = async (name: 'root' | 'admin' | 'user') => {
    const token = (await (await login(app, name)).json()).user.accessToken as string
    const headers = { authorization: `Bearer ${token}` }
    return {
      get: (path: string) => app.request(`${BASE}/api${path}`, { headers }),
      send: (method: string, path: string, body?: unknown) => app.request(`${BASE}/api${path}`, { method, headers: { ...headers, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }),
      post: (path: string, body: unknown) => post(app, `/api${path}`, body, headers),
      raw: (method: string, path: string, body: string) => app.request(`${BASE}/api${path}`, { method, headers: { ...headers, 'content-type': 'application/json' }, body })
    }
  }
  return { app, deps, rec, item, ep1, as }
}

describe('DELETE /podcasts/:id/episode/:episodeId', () => {
  test("takes the episode out of admin's playlist (playlist_removed), then emits item_updated with the item left", async () => {
    const { deps, rec, item, ep1, as } = await setup()
    const playlist = (await deps.db.select().from(playlists).where(eq(playlists.name, 'Podcast Playlist')))[0]!
    const res = await (await as('root')).send('DELETE', `/podcasts/${item.id}/episode/${ep1.id}`)
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.media.episodes.map((ep: { id: string }) => ep.id)).not.toContain(ep1.id)

    const realtime = rec.calls.filter((c) => c.port === 'realtime')
    expect(realtime.map((c) => [c.method, c.args[0], c.args[1]])).toEqual([
      ['clientEmitter', playlist.userId, 'playlist_removed'],
      ['libraryItemEmitter', 'item_updated', realtime[1]!.args[1]]
    ])
    const emitted = realtime[1]!.args[1] as LibraryItemExpanded & { media: PodcastExpanded }
    expect(emitted.id).toBe(item.id)
    expect(emitted.media.podcastEpisodes.map((ep) => ep.title)).toEqual(['Episode Two'])
    expect(emitted.libraryFiles!.map((f) => f.metadata.filename)).not.toContain('ep1.mp3')

    // the playlist as it was read before its deletion: no entries left
    expect(realtime[0]!.args[2]).toMatchObject({ id: playlist.id, userId: playlist.userId, name: 'Podcast Playlist', items: [] })

    expect(await deps.db.select().from(playlists).where(eq(playlists.id, playlist.id))).toEqual([])
    expect(await deps.db.select().from(podcastEpisodes).where(eq(podcastEpisodes.id, ep1.id))).toEqual([])
    expect((await deps.db.select().from(podcasts).where(eq(podcasts.id, item.mediaId!)))[0]!.numEpisodes).toBe(1)
  })

  test("the owner's playlist_updated leaves out entries the owner may not access (P2-R34)", async () => {
    const { deps, rec, item, ep1, as } = await setup()
    const playlist = (await deps.db.select().from(playlists).where(eq(playlists.name, 'Podcast Playlist')))[0]!
    const ep2 = (await deps.db.select().from(podcastEpisodes).where(eq(podcastEpisodes.title, 'Episode Two')))[0]!
    await deps.db.insert(playlistMediaItems).values({ id: crypto.randomUUID(), mediaItemId: ep2.id, mediaItemType: 'podcastEpisode', order: 2, createdAt: new Date(), playlistId: playlist.id })
    // the owner loses access to the podcast: explicit, and no explicit access
    const owner = (await deps.db.select().from(users).where(eq(users.id, playlist.userId!)))[0]!
    await deps.db
      .update(users)
      .set({ permissions: { ...owner.permissions!, accessExplicitContent: false } })
      .where(eq(users.id, owner.id))
    await deps.db.update(podcasts).set({ explicit: true }).where(eq(podcasts.id, item.mediaId!))

    expect((await (await as('root')).send('DELETE', `/podcasts/${item.id}/episode/${ep1.id}`)).status).toBe(200)
    const sent = rec.calls.filter((c) => c.port === 'realtime' && c.method === 'clientEmitter')
    expect(sent.map((c) => [c.args[0], c.args[1]])).toEqual([[owner.id, 'playlist_updated']])
    expect(sent[0]!.args[2]).toMatchObject({ id: playlist.id, items: [] })
    // the ep2 entry itself stays
    expect((await deps.db.select().from(playlistMediaItems).where(eq(playlistMediaItems.playlistId, playlist.id))).map((e) => e.mediaItemId)).toEqual([ep2.id])
  })

  test('an episode without an audio file fails the request (legacy throws: its process exits) and the server keeps answering', async () => {
    const { app, deps, item, ep1, as } = await setup()
    await deps.db.update(podcastEpisodes).set({ audioFile: null }).where(eq(podcastEpisodes.id, ep1.id))
    const root = await as('root')
    expect((await root.send('DELETE', `/podcasts/${item.id}/episode/${ep1.id}?hard=1`)).status).toBe(500)
    expect((await app.request(`${BASE}/healthcheck`)).status).toBe(200)
  })
})

describe('PATCH /podcasts/:id/episode/:episodeId', () => {
  test('saves only changed keys and emits item_updated once; the same values again write and emit nothing', async () => {
    const { deps, rec, item, ep1, as } = await setup()
    const admin = await as('admin')
    const payload = { publishedAt: 1733133600000, chapters: [{ id: 0, start: 0, end: 5, title: 'Intro' }], season: '4' }
    expect((await admin.send('PATCH', `/podcasts/${item.id}/episode/${ep1.id}`, payload)).status).toBe(200)
    const saved = (await deps.db.select().from(podcastEpisodes).where(eq(podcastEpisodes.id, ep1.id)))[0]!
    expect([saved.publishedAt?.valueOf(), saved.chapters, saved.season]).toEqual([1733133600000, payload.chapters, '4'])
    expect(rec.calls.filter((c) => c.port === 'realtime').map((c) => c.args[0])).toEqual(['item_updated'])

    expect((await admin.send('PATCH', `/podcasts/${item.id}/episode/${ep1.id}`, payload)).status).toBe(200)
    expect((await deps.db.select().from(podcastEpisodes).where(eq(podcastEpisodes.id, ep1.id)))[0]!.updatedAt).toEqual(saved.updatedAt)
    expect(rec.calls.filter((c) => c.port === 'realtime')).toHaveLength(1)

    // lodash isEqual is SameValueZero: a chapter start of -0 (raw JSON, JSON.stringify writes 0) is no change either
    const negativeZero = '{"chapters":[{"id":0,"start":-0,"end":5,"title":"Intro"}]}'
    expect((await admin.raw('PATCH', `/podcasts/${item.id}/episode/${ep1.id}`, negativeZero)).status).toBe(200)
    expect((await deps.db.select().from(podcastEpisodes).where(eq(podcastEpisodes.id, ep1.id)))[0]!.updatedAt).toEqual(saved.updatedAt)
    expect(rec.calls.filter((c) => c.port === 'realtime')).toHaveLength(1)
  })
})

// The fixture podcast is neither explicit nor tagged, so on the contract fixture only `restricted`'s library rule denies these routes.
// `user` gets `guest`'s explicit rule or `tagged`'s kind of tag rule (the test login knows only root, admin, user and restricted).
describe('a podcast the user may not see', () => {
  const restrictions: Array<[string, Record<string, unknown>, { explicit?: boolean; tags?: string[] }]> = [
    ['explicit, without explicit access', { accessExplicitContent: false }, { explicit: true }],
    ['tagged with a tag the user may not see', { accessAllTags: false, selectedTagsNotAccessible: true, itemTagsSelected: ['adult'] }, { tags: ['adult'] }]
  ]
  test.each(restrictions)('%s: 403 on GET episode, batch/get and batch/download', async (_name, permissions, podcast) => {
    const { deps, item, ep1, as } = await setup()
    const user = (await deps.db.select().from(users).where(eq(users.username, 'user')))[0]!
    await deps.db
      .update(users)
      .set({ permissions: { ...user.permissions!, ...permissions } })
      .where(eq(users.id, user.id))
    const actor = await as('user')
    const episodes = [{ libraryItemId: item.id, episodeId: ep1.id }]
    const answers = async () => [(await actor.get(`/podcasts/${item.id}/episode/${ep1.id}`)).status, (await actor.post('/podcasts/episodes/batch/get', { episodes })).status, (await actor.post('/podcasts/episodes/batch/download', { episodes })).status]
    expect(await answers()).toEqual([200, 200, 200])
    await deps.db.update(podcasts).set(podcast).where(eq(podcasts.id, item.mediaId!))
    expect(await answers()).toEqual([403, 403, 403])
  })
})

describe('POST /podcasts/episodes/batch/download', () => {
  test('403 without the download permission (no fixture user lacks it: the contract case is pending)', async () => {
    const { deps, item, ep1, as } = await setup()
    const user = (await deps.db.select().from(users).where(eq(users.username, 'user')))[0]!
    await deps.db
      .update(users)
      .set({ permissions: { ...user.permissions!, download: false } })
      .where(eq(users.id, user.id))
    const res = await (await as('user')).post('/podcasts/episodes/batch/download', { episodes: [{ libraryItemId: item.id, episodeId: ep1.id }] })
    expect(res.status).toBe(403)
  })
})

describe('GET /podcasts/:id/search-episode against a feed (the contract cases need A2 to set the feed URL)', () => {
  let server: ReturnType<typeof Bun.serve>
  beforeAll(() => {
    server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response(PODCAST_FEED_XML, { headers: { 'content-type': 'application/rss+xml' } }) })
  })
  afterAll(() => server.stop(true))

  test("fuse-matches the feed's episodes; no title, or a repeated one, is a 500", async () => {
    const { deps, item, as } = await setup({ SSRF_REQUEST_FILTER_WHITELIST: '127.0.0.1' })
    await deps.db
      .update(podcasts)
      .set({ feedURL: `http://127.0.0.1:${server.port}/feed.xml` })
      .where(eq(podcasts.id, item.mediaId!))
    const user = await as('user')
    const res = await user.get(`/podcasts/${item.id}/search-episode?title=beginning`)
    expect(res.status).toBe(200)
    const { episodes } = await res.json()
    expect(episodes[0].episode.title).toBe('Episode One: The Beginning')
    expect((await (await user.get(`/podcasts/${item.id}/search-episode?title=zzzzqqqq`)).json()).episodes).toEqual([])
    expect((await user.get(`/podcasts/${item.id}/search-episode`)).status).toBe(500)
    expect((await user.get(`/podcasts/${item.id}/search-episode?title=a&title=b`)).status).toBe(500)
  })
})

describe('helpers', () => {
  test('validateEpisodeBatchEntries refuses empty, malformed and duplicate entries', () => {
    const invalid = { errorStatus: 400 as const, errorMessage: 'Invalid payload' }
    expect(validateEpisodeBatchEntries([])).toEqual(invalid)
    expect(validateEpisodeBatchEntries([{ libraryItemId: 'a', episodeId: 'b' }], true)).toEqual(invalid)
    expect(
      validateEpisodeBatchEntries([
        { libraryItemId: 'a', episodeId: 'b' },
        { libraryItemId: 'a', episodeId: 'b' }
      ])
    ).toEqual(invalid)
    expect(
      validateEpisodeBatchEntries([
        { libraryItemId: 'a', episodeId: 'b' },
        { libraryItemId: 'a', episodeId: 'c' }
      ])
    ).toEqual({ libraryItemIds: ['a'], episodeIds: ['b', 'c'] })
  })

  test('buildEpisodeUpdatePayload keeps supported keys in body order and normalizes the enclosure', () => {
    const payload = buildEpisodeUpdatePayload({ index: 1, season: '2', title: 3, enclosure: { url: 'u', length: ' 12.7 ' }, publishedAt: Infinity, chapters: [{ title: '', start: 0 }] })
    expect(payload).toEqual({ season: '2', enclosureURL: 'u', enclosureType: null, enclosureSize: 12 })
    expect(Object.keys(payload)).toEqual(['season', 'enclosureURL', 'enclosureType', 'enclosureSize'])
  })

  test('buildEpisodeZipFileEntries names files under the podcast folder across podcasts and numbers repeats', () => {
    const resolved = (folder: string, filename: string) => ({ libraryItem: { path: `/m/${folder}` }, episode: { audioFile: { metadata: { path: `/m/${folder}/${filename}`, filename } } } }) as unknown as ResolvedEpisode
    const list = [resolved('A', 'ep.mp3'), resolved('A', 'ep.mp3'), resolved('B', 'ep.mp3'), resolved('A', 'ep.mp3')]
    expect(buildEpisodeZipFileEntries(list, false).map((e) => e.name)).toEqual(['ep.mp3', 'ep (2).mp3', 'ep (3).mp3', 'ep (4).mp3'])
    expect(buildEpisodeZipFileEntries(list, true).map((e) => e.name)).toEqual(['A/ep.mp3', 'A/ep (2).mp3', 'B/ep.mp3', 'A/ep (3).mp3'])
  })
})
