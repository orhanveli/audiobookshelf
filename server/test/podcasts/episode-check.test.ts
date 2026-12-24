import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test, type Mock } from 'bun:test'
import { eq } from 'drizzle-orm'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { libraryItems, podcasts, users } from '../../src/db/schema'
import { logger } from '../../src/lib/logger'
import type { RssPodcastEpisode } from '../../src/lib/podcast-feed'
import type { PortContext } from '../../src/ports/context'
import { PodcastDownloadService } from '../../src/podcasts/download-service'
import type { PodcastItem } from '../../src/services/podcasts/check-new'
import { BASE, login, makeApp, useTempDir } from '../auth/helpers'
import { recordingPorts } from '../helpers/recording-ports'
import { rssEpisode } from './download-fixtures'

useTempDir()

const FEED_URL = 'https://feed.test/feed.xml'

// Never answers: a started download stays the current one until the service stops
let silent: ReturnType<typeof Bun.serve>
beforeAll(() => {
  silent = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Promise<Response>(() => {}) })
})
afterAll(() => silent.stop(true))

const log = {} as Record<'debug' | 'info' | 'warn' | 'error', Mock<(...args: unknown[]) => void>>
const services: PodcastDownloadService[] = []
const folders: string[] = []
beforeEach(() => {
  for (const level of ['debug', 'info', 'warn', 'error'] as const) log[level] = spyOn(logger, level).mockImplementation(() => {}) as never
})
afterEach(async () => {
  for (const service of services.splice(0)) await service.stop()
  for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true })
  for (const spy of Object.values(log)) spy.mockRestore()
})
const lines = (level: keyof typeof log) => log[level].mock.calls.map((c) => c[0])

/**
 * The service on the fixture database and recording ports. The feed check is scripted by `feed` (what each call answers, then `[]`); the
 * saves are the real ones. `media` is written to the podcast row first.
 */
async function setup(feed: (RssPodcastEpisode[] | null)[] = [], opts: { maxFailed?: number; media?: Partial<typeof podcasts.$inferInsert> } = {}) {
  const rec = recordingPorts()
  const { app, deps } = await makeApp({ ports: rec.ports })
  const { id, mediaId } = (await deps.db.select().from(libraryItems).where(eq(libraryItems.mediaType, 'podcast')))[0]!
  await deps.db
    .update(podcasts)
    .set({ feedURL: FEED_URL, title: 'Show', autoDownloadEpisodes: true, ...opts.media })
    .where(eq(podcasts.id, mediaId!))
  const item = (await deps.libraryItems.getExpandedById(id)) as PodcastItem
  item.path = await mkdtemp(join(tmpdir(), 'abs-pd4-')) // only in memory: where a started download would write
  folders.push(item.path)

  const answers = [...feed]
  const check = spyOn(deps.areas.podcasts.checkNew, 'checkPodcastForNewEpisodes').mockImplementation(async () => (answers.length ? answers.shift()! : []))
  const ctx = {
    config: { ...deps.config, maxFailedEpisodeChecks: opts.maxFailed ?? 24 },
    libraryItems: deps.libraryItems,
    ports: () => rec.ports,
    deps: () => deps
  } as unknown as PortContext
  const service = new PodcastDownloadService(ctx, { fetchHooks: { isBlocked: () => false } })
  services.push(service)
  return {
    app,
    ports: rec.ports,
    deps,
    service,
    item,
    check,
    podcastRow: async () => (await deps.db.select().from(podcasts).where(eq(podcasts.id, mediaId!)))[0]!,
    itemRow: async () => (await deps.db.select().from(libraryItems).where(eq(libraryItems.id, id)))[0]!,
    notifications: () => rec.calls.filter((c) => c.port === 'notifications').map((c) => [c.method, ...c.args]),
    realtime: () => rec.calls.filter((c) => c.port === 'realtime').map((c) => [c.method, ...c.args])
  }
}

describe('runEpisodeCheck', () => {
  test('checks after the latest episode publishedAt, else lastEpisodeCheck, else 0, with the podcast limit', async () => {
    const t = await setup([], { media: { maxNewEpisodesToDownload: 7 } })
    const { media } = t.item
    const [first, second] = media.podcastEpisodes
    first!.publishedAt = new Date(5000)
    second!.publishedAt = new Date(3000)
    media.lastEpisodeCheck = new Date(9000)
    await t.service.runEpisodeCheck(t.item)

    first!.publishedAt = null
    second!.publishedAt = new Date(-1) // before 1970: legacy only takes dates above 0
    media.lastEpisodeCheck = new Date(9000)
    await t.service.runEpisodeCheck(t.item)

    media.lastEpisodeCheck = null
    await t.service.runEpisodeCheck(t.item)
    expect(t.check.mock.calls).toEqual([
      [t.item, 5000, 7],
      [t.item, 9000, 7],
      [t.item, 0, 7]
    ])
  })

  test('new episodes are downloaded as auto downloads and clear the failure count', async () => {
    const found = rssEpisode({ title: 'New', enclosure: { url: `http://127.0.0.1:${silent.port}/new.mp3`, type: 'audio/mpeg', length: '1' } })
    const t = await setup([null, [found], null])
    const download = spyOn(t.service, 'downloadEpisodes')
    await t.service.runEpisodeCheck(t.item)
    expect(download).not.toHaveBeenCalled()
    expect(await t.service.runEpisodeCheck(t.item)).toBe(true)
    expect(download.mock.calls).toEqual([[t.item, [found], true]])
    expect(t.service.currentDownload()).toMatchObject({ libraryItemId: t.item.id, libraryId: t.item.libraryId, episodeDisplayTitle: 'New' })
    expect(lines('info')).toContain('[PodcastManager] Found 1 new episodes for podcast "Show" - starting download')

    await t.service.runEpisodeCheck(t.item)
    expect(t.notifications()).toEqual([
      ['onRSSFeedFailed', FEED_URL, 1, 'Show'],
      ['onRSSFeedFailed', FEED_URL, 1, 'Show']
    ])
  })

  test('a check that finds nothing new clears the failure count too and downloads nothing', async () => {
    const t = await setup([null, [], null])
    for (let i = 0; i < 3; i++) await t.service.runEpisodeCheck(t.item)
    expect(t.notifications().map((n) => n[2])).toEqual([1, 1])
    expect(t.service.currentDownload()).toBeNull()
  })

  test('failed checks are counted per item, the last allowed one turns auto download off and resets the count', async () => {
    const t = await setup([null, null, null, null, null], { maxFailed: 3 })
    expect(await t.service.runEpisodeCheck(t.item)).toBe(true)
    expect(await t.service.runEpisodeCheck({ ...t.item, id: 'another-item' } as PodcastItem)).toBe(true) // its own count
    expect(await t.service.runEpisodeCheck(t.item)).toBe(true)
    expect((await t.podcastRow()).autoDownloadEpisodes).toBe(true)
    expect(await t.service.runEpisodeCheck(t.item)).toBe(false)
    expect((await t.podcastRow()).autoDownloadEpisodes).toBe(false)
    expect(await t.service.runEpisodeCheck(t.item)).toBe(false) // still off, counted from 1 again

    expect(t.notifications()).toEqual([
      ['onRSSFeedFailed', FEED_URL, 1, 'Show'],
      ['onRSSFeedFailed', FEED_URL, 1, 'Show'],
      ['onRSSFeedFailed', FEED_URL, 2, 'Show'],
      ['onRSSFeedDisabled', FEED_URL, 3, 'Show'],
      ['onRSSFeedFailed', FEED_URL, 1, 'Show']
    ])
    const failed = (n: number) => `[PodcastManager] runEpisodeCheck ${n} failed attempts at checking episodes for "Show"`
    expect(lines('warn')).toEqual([failed(1), failed(1), failed(2), failed(1)])
    expect(lines('error')).toEqual([`${failed(3)} - disabling auto download`])
  })

  test('maxFailedEpisodeChecks 0 never turns auto download off', async () => {
    const t = await setup(Array(30).fill(null), { maxFailed: 0 })
    for (let i = 0; i < 30; i++) expect(await t.service.runEpisodeCheck(t.item)).toBe(true)
    expect(t.notifications().at(-1)).toEqual(['onRSSFeedFailed', FEED_URL, 30, 'Show'])
  })

  test.each([
    ['failed', null],
    ['nothing new', []]
  ])("a run (%s) saves lastEpisodeCheck and the item's updatedAt, emits item_updated and answers autoDownloadEpisodes", async (_name, answer) => {
    const t = await setup([answer, answer], { media: { lastEpisodeCheck: new Date(1000) } })
    const before = Date.now()
    expect(await t.service.runEpisodeCheck(t.item)).toBe(true)
    const row = await t.podcastRow()
    expect(row.lastEpisodeCheck!.valueOf()).toBeGreaterThanOrEqual(before)
    expect(row.updatedAt.valueOf()).toBeGreaterThanOrEqual(before)
    expect((await t.itemRow()).updatedAt.valueOf()).toBeGreaterThanOrEqual(before)
    expect(t.realtime()).toEqual([['libraryItemEmitter', 'item_updated', t.item]])

    t.item.media.autoDownloadEpisodes = false
    expect(await t.service.runEpisodeCheck(t.item)).toBe(false)
  })

  test('auto download turned off by a user while the feed is fetched stays off (legacy saves changed fields only)', async () => {
    const t = await setup()
    t.check.mockImplementationOnce(async () => {
      await t.deps.db.update(podcasts).set({ autoDownloadEpisodes: false }).where(eq(podcasts.id, t.item.media.id))
      return []
    })
    await t.service.runEpisodeCheck(t.item)
    expect((await t.podcastRow()).autoDownloadEpisodes).toBe(false)
  })

  test.each([
    ['failed', null],
    ['new episodes', [rssEpisode()]]
  ])('a check whose feed answers (%s) after stop() saves, emits, notifies and counts nothing', async (_name, answer) => {
    const t = await setup([null], { media: { lastEpisodeCheck: new Date(1000) } })
    await t.service.runEpisodeCheck(t.item) // one failure on the count
    const rows = [await t.podcastRow(), await t.itemRow()]
    const [notified, emitted] = [t.notifications().length, t.realtime().length]
    const fetching = Promise.withResolvers<RssPodcastEpisode[] | null>()
    t.check.mockImplementationOnce(() => fetching.promise)
    const checking = t.service.runEpisodeCheck(t.item)
    await t.service.stop()
    for (const spy of Object.values(log)) spy.mockClear()
    await Bun.sleep(5) // a save would move the dates
    fetching.resolve(answer)

    expect(await checking).toBe(true)
    expect([await t.podcastRow(), await t.itemRow()]).toEqual(rows as never)
    expect(t.notifications()).toHaveLength(notified)
    expect(t.realtime()).toHaveLength(emitted)
    expect([...t.service['failedChecks']]).toEqual([[t.item.id, 1]])
    expect(Object.values(log).flatMap((spy) => spy.mock.calls)).toEqual([])
  })

  test('stop() ends a check that waits for its feed, and a check after it fetches nothing', async () => {
    const t = await setup()
    t.check.mockImplementationOnce(() => new Promise(() => {}))
    const checking = t.service.runEpisodeCheck(t.item)
    const start = Date.now()
    await t.service.stop()
    expect(Date.now() - start).toBeLessThan(1000)
    expect(await checking).toBe(true)
    expect(await t.service.runEpisodeCheck(t.item)).toBe(true)
    expect(t.check).toHaveBeenCalledTimes(1)
  })

  test('stop() waits for a check that is saving, so nothing is emitted after it; one that hangs is not waited for', async () => {
    const t = await setup()
    const { checkNew } = t.deps.areas.podcasts
    const saving = Promise.withResolvers<void>()
    spyOn(checkNew, 'finishEpisodeCheck').mockImplementationOnce(async (item) => {
      saving.resolve()
      await Bun.sleep(100)
      t.deps.ports.realtime.libraryItemEmitter('item_updated', item)
    })
    void t.service.runEpisodeCheck(t.item)
    await saving.promise
    await t.service.stop()
    expect(t.realtime()).toHaveLength(1)

    const hanging = await setup()
    const reached = Promise.withResolvers<void>()
    spyOn(hanging.deps.areas.podcasts.checkNew, 'finishEpisodeCheck').mockImplementationOnce(() => {
      reached.resolve()
      return new Promise(() => {})
    })
    void hanging.service.runEpisodeCheck(hanging.item)
    await reached.promise
    const start = Date.now()
    await hanging.service.stop()
    expect(Date.now() - start).toBeLessThan(5000)
  })
})

describe('GET /libraries/:id/episode-downloads', () => {
  test('answers only the downloads of podcasts the user may access', async () => {
    const t = await setup([], { media: { explicit: true } })
    t.ports.podcastDownloads = t.service
    const found = (title: string) => rssEpisode({ title, enclosure: { url: `http://127.0.0.1:${silent.port}/${title}.mp3?token=secret` } })
    t.service.downloadEpisodes(t.item, [found('One'), found('Two')])

    const { id, permissions } = (await t.deps.db.select().from(users).where(eq(users.username, 'user')))[0]!
    const { accessToken } = (await (await login(t.app, 'user')).json()).user
    const get = async (accessExplicitContent: boolean) => {
      await t.deps.db
        .update(users)
        .set({ permissions: { ...permissions!, accessAllLibraries: true, accessAllTags: true, accessExplicitContent } })
        .where(eq(users.id, id))
      const res = await t.app.request(`${BASE}/api/libraries/${t.item.libraryId}/episode-downloads`, { headers: { authorization: `Bearer ${accessToken}` } })
      expect(res.status).toBe(200)
      return res.json()
    }
    expect(await get(true)).toMatchObject({ currentDownload: { episodeDisplayTitle: 'One' }, queue: [{ episodeDisplayTitle: 'Two' }] })
    expect(await get(false)).toEqual({ queue: [] })
  })
})
