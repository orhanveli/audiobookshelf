import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test, type Mock } from 'bun:test'
import { eq } from 'drizzle-orm'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import * as fsPromises from 'node:fs/promises'
import { rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { libraries, libraryFolders, libraryItems, podcasts } from '../../src/db/schema'
import { logger } from '../../src/lib/logger'
import * as podcastFeed from '../../src/lib/podcast-feed'
import type { TaskJSON } from '../../src/ports'
import type { PortContext } from '../../src/ports/context'
import { PodcastDownloadService } from '../../src/podcasts/download-service'
import { importPodcastsFromFeedUrls } from '../../src/podcasts/opml-import'
import { TaskService } from '../../src/realtime/task-service'
import type { PodcastItem } from '../../src/services/podcasts/check-new'
import { makeApp, useTempDir } from '../auth/helpers'
import { recordingPorts } from '../helpers/recording-ports'

useTempDir()

const COVER = readFileSync(join(import.meta.dir, '../../../contract/fixtures/media/books/Author Two/Book Solo/cover.jpg'))
const rss = (title: string, extra = '') => `<?xml version="1.0"?>
<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"><channel>${title}${extra}
<item><title>One</title><enclosure url="https://feed.test/1.mp3" type="audio/mpeg"/></item></channel></rss>`

// `/feed?title=…&image=…` is a feed with that title; `/hang` does not answer until the test is over, `/stalled.jpg` sends a part of its body
const requests: string[] = []
let testOver = Promise.withResolvers<void>()
let stub: ReturnType<typeof Bun.serve>
beforeAll(() => {
  stub = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(req) {
      const url = new URL(req.url)
      requests.push(url.pathname)
      const image = url.searchParams.get('image')
      switch (url.pathname) {
        case '/feed':
          return new Response(rss(`<title><![CDATA[${url.searchParams.get('title')}]]></title>`, `${image ? `<itunes:image href="${new URL(image, url).href}"/>` : ''}<itunes:explicit>${url.searchParams.get('explicit') ?? 'no'}</itunes:explicit>`))
        case '/untitled':
          return new Response(rss(''))
        case '/full':
          return new Response(rss('<title>The Show: Live</title>', '<itunes:author>Host</itunes:author><language>en</language><itunes:explicit>true</itunes:explicit><description><![CDATA[<p>Hi</p><script>x()</script>]]></description><itunes:category text="Arts"><itunes:category text="Books"/></itunes:category>'))
        case '/no-items':
          return new Response('<rss><channel><title>Empty</title></channel></rss>')
        case '/cover.jpg':
          return new Response(COVER, { headers: { 'content-type': 'image/jpeg' } })
        case '/hang':
          return testOver.promise.then(() => new Response('late', { status: 500 }))
        case '/stalled.jpg': {
          const part = new ReadableStream({
            async start(out) {
              out.enqueue(COVER)
              out.enqueue(new Uint8Array(200_000))
              await testOver.promise
              out.close()
            }
          })
          return new Response(part, { headers: { 'content-type': 'image/jpeg' } })
        }
        default:
          return new Response('nope', { status: 500 })
      }
    }
  })
})
afterAll(() => stub.stop(true))
const url = (path: string) => new URL(path, stub.url).href
const feedUrl = (title: string, image = '') => url(`/feed?title=${encodeURIComponent(title)}&image=${encodeURIComponent(image)}`)

const log = {} as Record<'debug' | 'info' | 'warn' | 'error', Mock<(...args: unknown[]) => void>>
const folders: string[] = []
const services: PodcastDownloadService[] = []
beforeEach(() => {
  requests.length = 0
  testOver = Promise.withResolvers()
  for (const level of ['debug', 'info', 'warn', 'error'] as const) log[level] = spyOn(logger, level).mockImplementation(() => {}) as never
})
afterEach(async () => {
  for (const service of services.splice(0)) await service.stop()
  testOver.resolve()
  if (requests.includes('/hang')) await Bun.sleep(20) // the requests left behind log their failure while the log is still silenced
  for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true })
  for (const spy of Object.values(log)) spy.mockRestore()
})
const errors = () => log.error.mock.calls.map((c) => c[0])

/** The fixture podcast library with its folder moved to an empty temp dir, real tasks and recorded events. */
async function setup(env: Record<string, string> = { DISABLE_SSRF_REQUEST_FILTER: '1' }) {
  const rec = recordingPorts()
  const { deps } = await makeApp({ ports: rec.ports, env })
  const { db } = deps
  const ctx = { ...deps, ports: () => rec.ports, deps: () => deps } as unknown as PortContext
  rec.ports.tasks = new TaskService(ctx)
  const library = (await db.select().from(libraries).where(eq(libraries.mediaType, 'podcast')))[0]!
  const dir = mkdtempSync(join(tmpdir(), 'abs-pd5-'))
  folders.push(dir)
  await db.update(libraryFolders).set({ path: dir }).where(eq(libraryFolders.libraryId, library.id))
  const folder = (await db.select().from(libraryFolders).where(eq(libraryFolders.libraryId, library.id)))[0]!
  const service = new PodcastDownloadService(ctx)
  services.push(service)
  const before = new Set((await db.select({ id: libraryItems.id }).from(libraryItems)).map((row) => row.id))
  const calls = (port: string) => rec.calls.filter((c) => c.port === port)
  const tasks = (event: string) =>
    calls('realtime')
      .filter((c) => c.args[0] === event)
      .map((c) => c.args[1] as TaskJSON)
  return {
    deps,
    db,
    ctx,
    dir,
    folder,
    service,
    run: (urls: string[], auto = false) => importPodcastsFromFeedUrls(ctx, urls, folder, auto, new AbortController().signal),
    /** The items the import created. */
    added: async () => (await Promise.all((await db.select().from(libraryItems)).filter((row) => !before.has(row.id)).map((row) => deps.libraryItems.getExpandedById(row.id)))) as PodcastItem[],
    /** Event and cron calls of the import, in order: name and the item they carry. */
    itemCalls: () => rec.calls.filter((c) => c.method === 'libraryItemEmitter' || c.port === 'cron').map((c) => (c.port === 'cron' ? [c.method, c.args[0]] : c.args) as [string, PodcastItem]),
    tasks,
    /** `[description, descriptionSubs, error, errorKey]` of each failed feed's task. */
    failed: () =>
      tasks('task_started')
        .filter((task) => task.action === 'opml-import-feed')
        .map((task) => [task.description, task.descriptionSubs, task.error, task.errorKey]),
    result: () => tasks('task_finished').map((task) => task.description)
  }
}
const FAILED = 'MessageTaskOpmlImportFeedPodcastFailed'
const EXISTS = 'MessageTaskOpmlImportFeedPodcastExists'

describe('importPodcastsFromFeedUrls', () => {
  test("opens and finishes an opml-import task with legacy's strings", async () => {
    const t = await setup()
    await t.run([feedUrl('One'), url('/error')])
    const [started] = t.tasks('task_started')
    expect(started).toMatchObject({
      action: 'opml-import',
      data: {},
      title: 'OPML import',
      titleKey: 'MessageTaskOpmlImport',
      titleSubs: null,
      description: 'Creating podcasts from 2 RSS feeds',
      descriptionKey: 'MessageTaskOpmlImportDescription',
      descriptionSubs: [2],
      showSuccess: true,
      isFinished: false
    } as never)
    expect(t.tasks('task_finished')).toEqual([
      expect.objectContaining({ id: started!.id, description: 'Added 1 podcasts', descriptionKey: 'MessageTaskOpmlImportFinished', descriptionSubs: [1], isFailed: false, isFinished: true })
    ])
    expect(t.ctx.ports().tasks.tasksJSON()).toEqual([])
  })

  test('the podcast and item rows are those of a podcast created by hand, without iTunes fields', async () => {
    const t = await setup()
    await t.run([url('/full')], true)
    const [item, ...others] = await t.added()
    expect(others).toEqual([])
    const path = join(t.dir, 'The Show - Live')
    const { ino, mtimeMs } = await stat(path, { bigint: true })
    expect(item).toMatchObject({ path, relPath: 'The Show - Live', ino: String(ino), mtime: new Date(Number(mtimeMs)), mediaType: 'podcast', isFile: false, size: 0, libraryFiles: [], libraryId: t.folder.libraryId, libraryFolderId: t.folder.id, title: 'The Show: Live', titleIgnorePrefix: 'Show: Live' })
    expect(item!.media).toMatchObject({
      title: 'The Show: Live',
      author: 'Host',
      description: '<p>Hi</p>',
      releaseDate: '',
      genres: ['Arts:Books'],
      feedURL: url('/full'),
      imageURL: null,
      itunesPageURL: '',
      itunesId: '',
      itunesArtistId: '',
      language: '',
      explicit: true,
      autoDownloadEpisodes: true,
      autoDownloadSchedule: '0 * * * *',
      maxEpisodesToKeep: 0,
      maxNewEpisodesToDownload: 3,
      podcastEpisodes: []
    })
  })

  test.each([
    ['yes', true],
    ['True', true],
    [' YES ', true],
    ['no', false],
    ['false', false],
    ['clean', false],
    ['', false]
  ])('itunes:explicit "%s" is stored as %p', async (explicit, stored) => {
    const t = await setup()
    await t.run([`${feedUrl('Rated')}&explicit=${encodeURIComponent(explicit)}`])
    expect((await t.added()).map((item) => item.media.explicit)).toEqual([stored])
  })

  test('item_added carries the created item, and only an auto download podcast goes to the cron', async () => {
    const t = await setup()
    await t.run([feedUrl('Manual')])
    await t.run([feedUrl('Auto')], true)
    const calls = t.itemCalls()
    expect(calls.map(([name, item]) => [name, item.media.title])).toEqual([
      ['item_added', 'Manual'],
      ['item_added', 'Auto'],
      ['checkUpdatePodcastCron', 'Auto']
    ])
    expect(calls[0]![1].lastScanVersion).toBeUndefined() // no `scanVersion` key in the event, as legacy
  })

  test('the cover is downloaded into the item folder and added as a library file', async () => {
    const t = await setup()
    await t.run([feedUrl('Covered', '/cover.jpg')])
    const [item] = await t.added()
    const cover = join(t.dir, 'Covered', 'cover.jpg')
    expect(readFileSync(cover)).toEqual(COVER)
    expect(item!.media).toMatchObject({ coverPath: cover, imageURL: url('/cover.jpg') })
    expect(item!.libraryFiles).toMatchObject([{ fileType: 'image', metadata: { path: cover, relPath: 'cover.jpg', size: COVER.length } }])
    expect(t.itemCalls()[0]![1].media.coverPath).toBe(cover)
  })

  test('a cover that fails is logged and the podcast stays', async () => {
    const t = await setup()
    await t.run([feedUrl('Bare', '/error')])
    expect(errors()).toContain(`[PodcastManager] Download cover error from "${url('/error')}": Failed to download image from url`)
    expect((await t.added()).map((item) => item.media.coverPath)).toEqual([null])
    expect(t.itemCalls().map(([name]) => name)).toEqual(['item_added'])

    spyOn(t.deps.areas.items, 'uploadCoverFromUrl').mockRejectedValue(new Error('boom')) // no known way there
    await t.run([feedUrl('Thrown', '/cover.jpg')])
    expect(t.itemCalls().map(([name]) => name)).toEqual(['item_added', 'item_added'])
    expect(t.result()).toEqual(['Added 1 podcasts', 'Added 1 podcasts'])
  })
})

describe('a feed that cannot be imported', () => {
  test('a failed or empty feed gets a failed task that shows the host only, and the import goes on', async () => {
    const t = await setup()
    const secret = url('/error?token=s3cret').replace('http://', 'http://me:pw@')
    await t.run([secret, url('/no-items'), feedUrl('Good')])
    const { host } = stub.url
    const failure = [`Importing RSS feed "${host}"`, [host], 'Failed to get podcast feed', 'MessageTaskOpmlImportFeedFailed']
    expect(t.failed()).toEqual([failure, failure])
    expect(t.tasks('task_started')[1]).toMatchObject({ title: 'OPML import feed', titleKey: 'MessageTaskOpmlImportFeed', descriptionKey: 'MessageTaskOpmlImportFeedDescription', isFailed: true, isFinished: true })
    expect(JSON.stringify([...t.tasks('task_started'), ...t.tasks('task_finished')])).not.toMatch(/s3cret|pw/)
    expect(errors()).toContain(`[PodcastManager] createPodcastsFromFeedUrls: Failed to get podcast feed for "${secret}"`)
    expect(t.result()).toEqual(['Added 1 podcasts'])
  })

  test('feed and cover addresses go through the request filter', async () => {
    const t = await setup({})
    await t.run([feedUrl('Local')])
    expect([requests, await t.added()]).toEqual([[], []])
    expect(t.failed()).toHaveLength(1)

    const feed = await podcastFeed.getPodcastFeed(feedUrl('Local', '/cover.jpg'), { ...t.ctx.config, ssrf: { disabled: true, whitelist: [], expProxySupport: false } })
    requests.length = 0
    const fetched = spyOn(podcastFeed, 'getPodcastFeed').mockResolvedValue(feed)
    try {
      await t.run([feedUrl('Local', '/cover.jpg')])
    } finally {
      fetched.mockRestore()
    }
    expect(requests).toEqual([])
    expect((await t.added()).map((item) => item.media.coverPath)).toEqual([null])
  })

  test('of two feeds with the same title the second already exists, and the first is untouched', async () => {
    const t = await setup()
    await t.run([feedUrl('Same', '/cover.jpg'), feedUrl('Same')])
    expect(t.failed()).toEqual([['Creating podcast "Same"', ['Same'], 'Podcast already exists at path', EXISTS]])
    expect((await t.added()).map((item) => item.media.feedURL)).toEqual([feedUrl('Same', '/cover.jpg')])
    expect(readdirSync(join(t.dir, 'Same'))).toEqual(['cover.jpg'])
    expect(t.result()).toEqual(['Added 1 podcasts'])
  })

  test('two imports of the same feed at once create one podcast, whose folder stays', async () => {
    const t = await setup()
    await Promise.all([t.run([feedUrl('Twice')]), t.run([feedUrl('Twice')])])
    expect(await t.added()).toHaveLength(1)
    expect(t.failed().map((task) => task[3])).toEqual([EXISTS])
    expect(readdirSync(t.dir)).toEqual(['Twice'])
  })

  test('a folder that cannot be created', async () => {
    const t = await setup()
    writeFileSync(join(t.dir, 'Taken'), 'a file')
    await t.run([feedUrl('Taken'), feedUrl('Good')])
    expect(t.failed()).toEqual([['Creating podcast "Taken"', ['Taken'], 'Failed to create podcast folder', FAILED]])
    expect(errors()).toContain(`[PodcastManager] createPodcastsFromFeedUrls: Failed to create podcast folder at "${join(t.dir, 'Taken')}"`)
    expect(readFileSync(join(t.dir, 'Taken'), 'utf8')).toBe('a file')
    expect(t.result()).toEqual(['Added 1 podcasts'])
  })

  test('rows that cannot be written: none stays, nor a folder that the import created; an older folder stays', async () => {
    const t = await setup()
    mkdirSync(join(t.dir, 'Old Bad'))
    t.deps.sqlite.exec("CREATE TRIGGER no_bad BEFORE INSERT ON libraryItems WHEN NEW.title LIKE '%Bad' BEGIN SELECT RAISE(ABORT, 'disk full'); END")
    await t.run([feedUrl('Old Bad'), feedUrl('New Bad'), feedUrl('Good')])
    expect(t.failed()).toEqual(['Old Bad', 'New Bad'].map((title) => [`Creating podcast "${title}"`, [title], 'Failed to create podcast library item', FAILED]))
    expect(errors()).toContain('[PodcastManager] createPodcastsFromFeedUrls: Failed to create podcast library item for "New Bad"')
    expect((await t.db.select().from(podcasts)).map((row) => row.title)).not.toContain('New Bad')
    expect(readdirSync(t.dir).sort()).toEqual(['Good', 'Old Bad'])
    expect(t.result()).toEqual(['Added 1 podcasts'])
  })

  test.each([['..'], ['../..'], ['/'], ['...'], ['.\\.'], [' . . ']])('a title that leaves no folder name (%p) creates nothing', async (title) => {
    const t = await setup()
    await t.run([feedUrl(title)])
    expect(t.failed().map((task) => task.slice(2))).toEqual([['Failed to create podcast folder', FAILED]])
    expect([await t.added(), readdirSync(t.dir)]).toEqual([[], []])
  })

  test('a feed without a title creates nothing; dots and slashes inside a title stay in the library folder', async () => {
    const t = await setup()
    await t.run([url('/untitled'), feedUrl('../../Evil')])
    expect(t.failed()).toEqual([['Creating podcast ""', [''], 'Failed to create podcast folder', FAILED]])
    expect((await t.added()).map((item) => item.path)).toEqual([join(t.dir, '....Evil')])
  })
})

describe('createPodcastsFromFeedUrls and stop()', () => {
  test('returns at once and imports in the background', async () => {
    const t = await setup()
    expect(t.service.createPodcastsFromFeedUrls([feedUrl('One')], t.folder, false)).toBeUndefined()
    expect(t.ctx.ports().tasks.tasksJSON()).toHaveLength(1)
    while (!t.result().length) await Bun.sleep(5)
    expect(t.result()).toEqual(['Added 1 podcasts'])
  })

  test('an unexpected throw is logged, not an unhandled rejection', async () => {
    const t = await setup()
    spyOn(t.ctx.ports().tasks, 'createAndAddTask').mockImplementation(() => {
      throw new Error('boom')
    })
    t.service.createPodcastsFromFeedUrls([feedUrl('One')], t.folder, false)
    while (!errors().length) await Bun.sleep(5)
    expect(errors()).toEqual(['[PodcastManager] OPML import failed'])
  })

  test.each([
    ['feed', () => url('/hang'), 0],
    ['cover', () => feedUrl('Half', '/hang'), 1]
  ])('a stop while a %s hangs ends the import at once, starts no other feed and finishes the task', async (_name, hanging, count) => {
    const t = await setup()
    t.service.createPodcastsFromFeedUrls([hanging(), feedUrl('Next')], t.folder, true)
    while (!requests.includes('/hang')) await Bun.sleep(5)
    const start = Date.now()
    await t.service.stop()
    expect(Date.now() - start).toBeLessThan(1000)
    expect(t.ctx.ports().tasks.tasksJSON()).toEqual([])
    expect(t.result()).toEqual([`Added ${count} podcasts`])
    expect([t.failed(), t.itemCalls()]).toEqual([[], []])
    expect((await t.added()).map((item) => item.title)).toEqual(['Half'].slice(0, count))
    expect(existsSync(join(t.dir, 'Next'))).toBe(false)

    t.service.createPodcastsFromFeedUrls([feedUrl('Late')], t.folder, false)
    expect(t.tasks('task_started')).toHaveLength(1)
  })

  test('a stop in the middle of a cover leaves the podcast without a cover and no file of it', async () => {
    const t = await setup()
    const folder = join(t.dir, 'Half')
    t.service.createPodcastsFromFeedUrls([feedUrl('Half', '/stalled.jpg')], t.folder, false)
    while (!existsSync(join(folder, '.cover.download'))) await Bun.sleep(5)
    const start = Date.now()
    await t.service.stop()
    expect(Date.now() - start).toBeLessThan(1000)
    expect(t.result()).toEqual(['Added 1 podcasts'])
    await Bun.sleep(100) // nothing writes it again
    expect(readdirSync(folder)).toEqual([])
    expect((await t.added()).map((item) => [item.media.coverPath, item.libraryFiles])).toEqual([[null, []]])
  })

  test('a cover that is complete when the stop comes is saved with the podcast', async () => {
    const t = await setup()
    const { items } = t.deps.areas
    const upload = items.uploadCoverFromUrl
    let stopping: Promise<void> | undefined
    spyOn(items, 'uploadCoverFromUrl').mockImplementation(async (...args) => {
      const result = await upload(...args)
      stopping = t.service.stop()
      return result
    })
    t.service.createPodcastsFromFeedUrls([feedUrl('Whole', '/cover.jpg')], t.folder, false)
    while (!stopping) await Bun.sleep(5)
    await stopping
    const cover = join(t.dir, 'Whole', 'cover.jpg')
    expect((await t.added()).map((item) => [item.media.coverPath, item.libraryFiles!.length])).toEqual([[cover, 1]])
    expect(t.itemCalls()).toEqual([])
  })

  test('a stop while the folder is created writes no rows and leaves no folder', async () => {
    const t = await setup()
    const { mkdir } = fsPromises
    const made = Promise.withResolvers<void>()
    const spy = spyOn(fsPromises, 'mkdir').mockImplementation((async (...args: Parameters<typeof mkdir>) => {
      const created = await mkdir(...args)
      made.resolve()
      await Bun.sleep(50)
      return created
    }) as never)
    try {
      t.service.createPodcastsFromFeedUrls([feedUrl('Cut')], t.folder, false)
      await made.promise
      await t.service.stop()
    } finally {
      spy.mockRestore()
    }
    expect([await t.added(), readdirSync(t.dir), t.failed(), t.result()]).toEqual([[], [], [], ['Added 0 podcasts']])
  })
})
