import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { eq } from 'drizzle-orm'
import { PODCAST_FEED_XML } from '../../../contract/stubs/podcasts'
import { libraryItems, podcastEpisodes, podcasts } from '../../src/db/schema'
import type { LibraryItemExpanded, PodcastExpanded } from '../../src/services/library-items'
import type { PodcastEpisodeMatcher } from '../../src/services/podcasts/check-new'
import { BASE, login, makeApp, post, useTempDir } from '../auth/helpers'
import { recordingPorts } from '../helpers/recording-ports'

useTempDir()

let feedServer: ReturnType<typeof Bun.serve>
beforeAll(() => {
  feedServer = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response(PODCAST_FEED_XML, { headers: { 'content-type': 'application/rss+xml' } }) })
})
afterAll(() => feedServer.stop(true))

/** App on the fixture (the stub feed's loopback address whitelisted), the podcast pointed at the stub feed, an admin client. */
async function setup() {
  const rec = recordingPorts()
  const { app, deps } = await makeApp({ ports: rec.ports, env: { SSRF_REQUEST_FILTER_WHITELIST: '127.0.0.1' } })
  const item = (await deps.db.select().from(libraryItems).where(eq(libraryItems.mediaType, 'podcast')))[0]!
  await deps.db
    .update(podcasts)
    .set({ feedURL: `http://127.0.0.1:${feedServer.port}/feed.xml` })
    .where(eq(podcasts.id, item.mediaId!))
  const token = (await (await login(app, 'admin')).json()).user.accessToken as string
  const headers = { authorization: `Bearer ${token}` }
  const admin = {
    get: (path: string) => app.request(`${BASE}/api${path}`, { headers }),
    post: (path: string, body?: unknown) => post(app, `/api${path}`, body, headers)
  }
  return { deps, rec, item, admin }
}

const portCalls = (rec: ReturnType<typeof recordingPorts>, port: string) => rec.calls.filter((c) => c.port === port)

describe('GET /podcasts/:id/checknew', () => {
  test('queues the new episodes once (isAutoDownload false), saves lastEpisodeCheck and the item updatedAt, emits item_updated', async () => {
    const { deps, rec, item, admin } = await setup()
    const before = Date.now()
    const res = await admin.get(`/podcasts/${item.id}/checknew`)
    expect(res.status).toBe(200)
    const { episodes } = await res.json()
    // the stub's two dated episodes (the fixture's episodes have no guid or enclosure URL); the undated one is never new
    expect(episodes.map((ep: { title: string }) => ep.title)).toEqual(['Episode One: The Beginning', 'Episode Two'])

    const downloads = portCalls(rec, 'podcastDownloads')
    expect(downloads.map((c) => [c.method, (c.args[0] as LibraryItemExpanded).id, c.args[1], c.args[2]])).toEqual([['downloadEpisodes', item.id, episodes, false]])
    // the expanded item, with its episodes
    expect((downloads[0]!.args[0] as LibraryItemExpanded & { media: PodcastExpanded }).media.podcastEpisodes).toHaveLength(2)

    const podcast = (await deps.db.select().from(podcasts).where(eq(podcasts.id, item.mediaId!)))[0]!
    const row = (await deps.db.select().from(libraryItems).where(eq(libraryItems.id, item.id)))[0]!
    expect(podcast.lastEpisodeCheck!.valueOf()).toBeGreaterThanOrEqual(before)
    expect(podcast.updatedAt.valueOf()).toBeGreaterThanOrEqual(before)
    expect(row.updatedAt.valueOf()).toBeGreaterThanOrEqual(before)

    const realtime = portCalls(rec, 'realtime')
    expect(realtime.map((c) => [c.method, c.args[0]])).toEqual([['libraryItemEmitter', 'item_updated']])
    expect((realtime[0]!.args[1] as LibraryItemExpanded & { media: PodcastExpanded }).media.lastEpisodeCheck).toEqual(podcast.lastEpisodeCheck)
  })

  test('limit: a number caps the list, an empty one means no cap, anything else is 3; episodes already held are skipped', async () => {
    const { deps, rec, item, admin } = await setup()
    const titles = async (query: string) => ((await (await admin.get(`/podcasts/${item.id}/checknew${query}`)).json()).episodes as Array<{ title: string }>).map((ep) => ep.title)
    // each check moves lastEpisodeCheck to now, after the stub's dates: put it back to "never"
    const never = () =>
      deps.db
        .update(podcasts)
        .set({ lastEpisodeCheck: new Date(0) })
        .where(eq(podcasts.id, item.mediaId!))
    expect(await titles('?limit=1')).toEqual(['Episode One: The Beginning'])
    await never()
    expect(await titles('?limit=')).toEqual(['Episode One: The Beginning', 'Episode Two'])
    await never()
    expect(await titles('?limit=x')).toEqual(['Episode One: The Beginning', 'Episode Two'])
    // a date before 1970: the undated episode (legacy's `null > n` is `0 > n`) is new too
    await deps.db
      .update(podcasts)
      .set({ lastEpisodeCheck: new Date(-1000) })
      .where(eq(podcasts.id, item.mediaId!))
    expect(await titles('?limit=')).toEqual(['Episode One: The Beginning', 'Episode Two', 'Episode Three & Friends'])

    // Episode One by guid, Episode Two by enclosure URL
    const [one, two] = await deps.db.select().from(podcastEpisodes)
    await deps.db
      .update(podcastEpisodes)
      .set({ extraData: { guid: 'stub-episode-1' } })
      .where(eq(podcastEpisodes.id, one!.id))
    await deps.db.update(podcastEpisodes).set({ enclosureURL: 'https://example.com/stub/episode-2.mp3' }).where(eq(podcastEpisodes.id, two!.id))
    await never()
    expect(await titles('')).toEqual([])
    // nothing new: no download
    expect(portCalls(rec, 'podcastDownloads')).toHaveLength(4)
  })

  test('a feed that cannot be fetched (here: refused by the SSRF filter): an empty list, no download, lastEpisodeCheck still saved and emitted', async () => {
    const { deps, rec, item, admin } = await setup()
    await deps.db.update(podcasts).set({ feedURL: 'http://127.0.0.2/feed.xml' }).where(eq(podcasts.id, item.mediaId!))
    const res = await admin.get(`/podcasts/${item.id}/checknew`)
    expect([res.status, await res.json()]).toEqual([200, { episodes: [] }])
    expect((await deps.db.select().from(podcasts).where(eq(podcasts.id, item.mediaId!)))[0]!.lastEpisodeCheck!.valueOf()).toBeGreaterThan(0)
    expect(portCalls(rec, 'podcastDownloads')).toEqual([])
    expect(portCalls(rec, 'realtime').map((c) => [c.method, c.args[0]])).toEqual([['libraryItemEmitter', 'item_updated']])
  })
})

describe('queue routes', () => {
  test('download-episodes hands the item and the body to the port without the auto-download flag; clear-queue and downloads use the id', async () => {
    const { rec, item, admin } = await setup()
    const body = [{ title: 'A', enclosure: { url: 'https://example.com/a.mp3' } }]
    expect([(await admin.post(`/podcasts/${item.id}/download-episodes`, body)).status, (await admin.get(`/podcasts/${item.id}/clear-queue`)).status]).toEqual([200, 200])
    expect(await (await admin.get(`/podcasts/${item.id}/downloads`)).json()).toEqual({ downloads: [] })
    const calls = portCalls(rec, 'podcastDownloads')
    expect(calls.map((c) => [c.method, c.args.length])).toEqual([
      ['downloadEpisodes', 2],
      ['clearDownloadQueue', 1],
      ['getEpisodeDownloadsInQueue', 1]
    ])
    expect([(calls[0]!.args[0] as LibraryItemExpanded).id, calls[0]!.args[1], calls[1]!.args[0], calls[2]!.args[0]]).toEqual([item.id, body, item.id, item.id])
  })
})

describe('POST /podcasts/:id/match-episodes', () => {
  test("answers A7's count, passes ?override=1, and emits item_updated only when something changed", async () => {
    const { deps, rec, item, admin } = await setup()
    const asked: Array<[string, unknown]> = []
    let answer = 2
    const matcher: PodcastEpisodeMatcher = {
      async quickMatchPodcastEpisodes(li, options) {
        asked.push([li.id, options])
        return answer
      }
    }
    Object.assign(deps.areas.metadata, matcher)
    expect(await (await admin.post(`/podcasts/${item.id}/match-episodes?override=1`)).json()).toEqual({ numEpisodesUpdated: 2 })
    answer = 0
    expect(await (await admin.post(`/podcasts/${item.id}/match-episodes`)).json()).toEqual({ numEpisodesUpdated: 0 })
    expect(asked).toEqual([
      [item.id, { overrideDetails: true }],
      [item.id, { overrideDetails: false }]
    ])
    expect(portCalls(rec, 'realtime').map((c) => [c.method, c.args[0], (c.args[1] as LibraryItemExpanded).id])).toEqual([['libraryItemEmitter', 'item_updated', item.id]])
  })
})
