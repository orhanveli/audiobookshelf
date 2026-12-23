import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test, type Mock } from 'bun:test'
import { mkdtemp, readdir, readFile, readlink, rename, rm, symlink, writeFile } from 'node:fs/promises'
import * as fsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { logger } from '../../src/lib/logger'
import type { FfmpegResult, FfmpegRunOptions } from '../../src/media/ffmpeg'
import type { PortContext } from '../../src/ports/context'
import { PodcastDownloadService } from '../../src/podcasts/download-service'
import type { PodcastEpisodeDownload } from '../../src/podcasts/episode-download'
import type { AuthedUser } from '../../src/services/tokens'
import type { LibraryItemExpanded } from '../../src/services/library-items'
import { recordingPorts } from '../helpers/recording-ports'
import { brokenFeed, podcastItem, rssEpisode } from './download-fixtures'

const requests: string[] = []
let feed: ReturnType<typeof Bun.serve>
beforeAll(() => {
  feed = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(req) {
      const { pathname } = new URL(req.url)
      requests.push(pathname)
      if (pathname === '/404.mp3') return new Response('gone', { status: 404 })
      if (pathname === '/silent.mp3') return new Promise<Response>(() => {}) // never answers
      const again = requests.filter((r) => r === pathname).length > 1
      if (pathname === '/then-404.mp3' && again) return new Response('gone', { status: 404 })
      if (pathname === '/endless.mp3' || (pathname === '/then-endless.mp3' && again)) return new Response(new ReadableStream({ start: (c) => c.enqueue(new Uint8Array(10)) }))
      return new Response('episode bytes')
    }
  })
})
afterAll(() => feed.stop(true))

const log = {} as Record<'debug' | 'info' | 'warn' | 'error', Mock<(...args: unknown[]) => void>>
const services: PodcastDownloadService[] = []
const folders: string[] = []
beforeEach(() => {
  requests.length = 0
  for (const level of ['debug', 'info', 'warn', 'error'] as const) log[level] = spyOn(logger, level).mockImplementation(() => {}) as never
})
afterEach(async () => {
  for (const service of services.splice(0)) await service.stop()
  for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true })
  for (const spy of Object.values(log)) spy.mockRestore()
})
const lines = (level: keyof typeof log) => log[level].mock.calls.map((c) => c[0])

const url = (path: string) => `http://127.0.0.1:${feed.port}${path}`
const episode = (path: string, title = path) => rssEpisode({ title, enclosure: { url: url(path), type: 'audio/mpeg', length: '13' } })
const tempItem = async (overrides: Partial<LibraryItemExpanded> = {}) => {
  const folder = await mkdtemp(join(tmpdir(), 'abs-pd2-'))
  folders.push(folder)
  return { ...podcastItem({}, folder), ...overrides }
}

async function until(condition: () => boolean): Promise<void> {
  const deadline = Date.now() + 3000
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('condition not met within 3 s')
    await Bun.sleep(5)
  }
}

/** A user who may open every library; the test podcast is explicit. */
const user = (accessExplicitContent: boolean) => ({ type: 'user', isActive: true, permissions: { accessAllLibraries: true, accessAllTags: true, accessExplicitContent } }) as unknown as AuthedUser

/** What a run of the fake ffmpeg does: exit with a code (writing the target), or run until it is aborted. */
type Run = number | 'hang'

/**
 * The service on recording ports, a fake runner scripted by `runs` (default: exit 0) and scripted `addDownloadedEpisode` answers
 * (default: true). Requests are guarded, with `fetchHooks` letting the loopback stub through.
 */
function setup(script: { runs?: Run[]; added?: (boolean | Error | Promise<boolean>)[]; onExit?: () => void } = {}) {
  const { ports, calls } = recordingPorts()
  const runs: { target: string; callsBefore: number; aborted: boolean }[] = []
  const adds: { target: string; content: string }[] = []
  const media = {
    async ffmpeg(args: string[], opts: FfmpegRunOptions = {}): Promise<FfmpegResult> {
      const run = { target: args.at(-1)!, callsBefore: calls.length, aborted: false }
      const outcome = script.runs?.[runs.length] ?? 0
      runs.push(run)
      if (outcome === 'hang') {
        await writeFile(run.target, 'half')
        if (!opts.signal!.aborted) await new Promise<void>((resolve) => opts.signal!.addEventListener('abort', () => resolve(), { once: true }))
        run.aborted = true
        return { code: null, signal: 'SIGKILL', killed: true, stderrTail: [] }
      }
      await new Response(opts.stdin).text().catch(() => '') // ffmpeg takes a broken stdin for the end of the input
      await writeFile(run.target, 'tagged')
      script.onExit?.()
      return { code: outcome, signal: null, killed: false, stderrTail: [] }
    }
  }
  class TestService extends PodcastDownloadService {
    protected override async addDownloadedEpisode(dl: PodcastEpisodeDownload): Promise<boolean> {
      const answer = script.added?.[adds.length] ?? true
      adds.push({ target: dl.targetPath, content: await readFile(dl.tempPath, 'utf8') })
      if (answer !== false && !(answer instanceof Promise)) await rename(dl.tempPath, dl.targetPath)
      if (answer instanceof Error) throw answer
      return answer
    }
  }
  const ctx = {
    config: { ssrf: { disabled: false, whitelist: [], expProxySupport: false }, podcastDownloadTimeout: 5000 },
    ports: () => ports,
    deps: () => ({ media }),
    libraryItems: { getExpandedById: async (id: string) => (id === 'gone' ? null : { ...podcastItem(), id }) }
  } as unknown as PortContext
  const service = new TestService(ctx, { fetchHooks: { isBlocked: () => false } })
  services.push(service)
  const emits = () => calls.filter((c) => c.port === 'realtime').map((c) => c.args as [string, Record<string, unknown>])
  return {
    service,
    ports,
    calls,
    runs,
    adds,
    emits,
    queueDetails: () => service.getDownloadQueueDetails('lib-1', user(true)),
    emitted: (event: string) => emits().filter(([e]) => e === event).map(([, data]) => data),
    finishedTasks: () => calls.filter((c) => c.port === 'tasks' && c.method === 'taskFinished').map((c) => (c.args[0] as { toJSON(): Record<string, unknown> }).toJSON()),
    idle: () => until(() => service.currentDownload() === null)
  }
}

describe('queue', () => {
  test('downloadEpisodes starts the first and queues the rest', async () => {
    const t = setup({ runs: ['hang'] })
    const item = await tempItem()
    t.service.downloadEpisodes(item, [episode('/1.mp3', 'One'), episode('/2.mp3', 'Two')])

    expect(t.calls.slice(0, 3).map((c) => [c.port, c.method, ...c.args.slice(0, 1)])).toEqual([
      ['tasks', 'createAndAddTask', 'download-podcast-episode'],
      ['realtime', 'emitter', 'episode_download_started'],
      ['realtime', 'emitter', 'episode_download_queued']
    ])
    expect(t.calls[0]!.args).toEqual([
      'download-podcast-episode',
      { text: 'Downloading episode', key: 'MessageDownloadingEpisode' },
      { text: 'Downloading episode "One".', key: 'MessageTaskDownloadingEpisodeDescription', subs: ['One'] },
      false,
      { libraryId: 'lib-1', libraryItemId: 'item-1' }
    ])
    const [started] = t.emitted('episode_download_started')
    const [queued] = t.emitted('episode_download_queued')
    expect(started).toMatchObject({ episodeDisplayTitle: 'One', url: url('/1.mp3'), libraryItemId: 'item-1', libraryId: 'lib-1', isFinished: false })
    expect(queued).toMatchObject({ episodeDisplayTitle: 'Two', url: url('/2.mp3') })
    expect<unknown>(t.service.currentDownload()).toEqual(started)
    expect<unknown>(t.service.getEpisodeDownloadsInQueue('item-1')).toEqual([queued])
    expect(t.service.getEpisodeDownloadsInQueue('item-2')).toEqual([])
    expect<unknown>(t.queueDetails()).toEqual({ currentDownload: started, queue: [queued] })
  })

  test("getDownloadQueueDetails(libraryId) keeps only that library's downloads", async () => {
    const t = setup({ runs: ['hang'] })
    t.service.downloadEpisodes(await tempItem(), [episode('/1.mp3')])
    t.service.downloadEpisodes(await tempItem({ id: 'item-2', libraryId: 'lib-2' }), [episode('/2.mp3')])
    const own = t.service.getDownloadQueueDetails('lib-1', user(true))
    expect(own.currentDownload?.url).toBe(url('/1.mp3'))
    expect(own.queue).toEqual([])
    const other = t.service.getDownloadQueueDetails('lib-2', user(true))
    expect(other.currentDownload).toBeUndefined()
    expect(other.queue.map((d) => d.url)).toEqual([url('/2.mp3')])
  })

  test('the same url for the same item is not queued twice, for another item it is', async () => {
    const t = setup({ runs: ['hang'] })
    const item = await tempItem()
    t.service.downloadEpisodes(item, [episode('/1.mp3', 'One'), episode('/2.mp3', 'Two'), episode('/2.mp3', 'Two again'), episode('/1.mp3', 'One again')])
    // legacy names the running download in the first warning
    expect(lines('warn')).toEqual(['[PodcastManager] Episode already in queue: "One"', '[PodcastManager] Episode download already in progress for "One again"'])
    expect(t.queueDetails().queue).toHaveLength(1)
    t.service.downloadEpisodes(await tempItem({ id: 'item-2' }), [episode('/1.mp3'), episode('/2.mp3')])
    expect(t.service.getEpisodeDownloadsInQueue('item-2')).toHaveLength(2)
  })

  test("clearDownloadQueue(itemId) drops only that item's downloads and emits, without an id it drops all and emits nothing", async () => {
    const t = setup({ runs: ['hang'] })
    const cleared = () => t.emitted('episode_download_queue_cleared')
    const item = await tempItem()
    t.service.downloadEpisodes(item, [episode('/1.mp3')])
    // the queue is empty (one is running): nothing at all, with or without an id
    t.service.clearDownloadQueue('item-1')
    t.service.clearDownloadQueue()
    expect(cleared()).toEqual([])
    expect(lines('info')).toEqual([])

    t.service.downloadEpisodes(item, [episode('/2.mp3'), episode('/3.mp3')])
    t.service.downloadEpisodes(await tempItem({ id: 'item-2' }), [episode('/4.mp3')])
    t.service.clearDownloadQueue('item-1')
    expect(t.queueDetails().queue.map((d) => d.url)).toEqual([url('/4.mp3')])
    // legacy checks the whole queue: an item with nothing queued still gets the event
    t.service.clearDownloadQueue('item-3')
    await until(() => cleared().length === 2)
    expect<unknown>(cleared()).toEqual(['item-1', 'item-3'])
    t.service.clearDownloadQueue()
    expect(t.queueDetails().queue).toEqual([])
    expect(cleared()).toHaveLength(2)
    expect(lines('info')).toEqual([
      '[PodcastManager] Clearing downloads in queue for item "item-1" (2)',
      '[PodcastManager] Clearing downloads in queue for item "item-3" (0)',
      '[PodcastManager] Clearing all downloads in queue (1)'
    ])
    expect(t.service.currentDownload()?.url).toBe(url('/1.mp3'))
  })

  test('every download event goes only to users who may access the podcast', async () => {
    const t = setup({ runs: [0, 'hang'] })
    const item = await tempItem() // explicit
    t.service.downloadEpisodes(item, [episode('/1.mp3', 'One'), episode('/2.mp3', 'Two'), episode('/3.mp3', 'Three')])
    await until(() => t.runs.length === 2)
    t.service.clearDownloadQueue('item-1') // its item is queued
    t.service.downloadEpisodes(await tempItem({ id: 'item-2' }), [episode('/4.mp3')])
    t.service.clearDownloadQueue('item-1') // its item is only downloading, or not known here
    await until(() => t.emitted('episode_download_queue_cleared').length === 2)

    const events = t.calls.filter((c) => c.method === 'emitter').map(({ args }) => {
      const filter = args[2] as ((u: AuthedUser) => boolean) | undefined
      return [args[0], filter?.(user(true)), filter?.(user(false))]
    })
    expect(new Set(events.map(([event]) => event))).toEqual(new Set(['episode_download_started', 'episode_download_queued', 'episode_download_finished', 'episode_download_queue_cleared']))
    for (const event of events) expect(event).toEqual([event[0], true, false])
  })

  test('clearing the queue for an item that is gone emits nothing', async () => {
    const t = setup({ runs: ['hang'] })
    t.service.downloadEpisodes(await tempItem(), [episode('/1.mp3'), episode('/2.mp3')])
    t.service.clearDownloadQueue('gone')
    await Bun.sleep(5)
    expect(t.emitted('episode_download_queue_cleared')).toEqual([])
  })

  test.each([
    ['an undecodable url', { title: 'Bad', enclosure: { url: 'https://a/100%.mp3' } }, URIError],
    ['no enclosure', { title: 'Bad' }, TypeError]
  ])('an episode legacy cannot set up stops the batch there: %s', async (_name, bad, errorType) => {
    const t = setup({ runs: ['hang'] })
    t.service.downloadEpisodes(await tempItem(), [episode('/1.mp3'), bad, episode('/2.mp3')])
    expect(t.service.currentDownload()?.url).toBe(url('/1.mp3'))
    expect(t.queueDetails().queue).toEqual([])
    expect(log.error.mock.calls).toEqual([['[PodcastManager] Failed to queue podcast episode downloads', expect.any(errorType)]])
  })
})

describe('download', () => {
  test('success: the task and the download finish, then the next one starts', async () => {
    const t = setup({ runs: [0, 'hang'] })
    const item = await tempItem()
    t.service.downloadEpisodes(item, [episode('/1.mp3', 'One'), episode('/2.mp3', 'Two')])
    await until(() => t.runs.length === 2)

    expect(t.adds).toEqual([{ target: join(item.path!, 'One.mp3'), content: 'tagged' }])
    expect(t.finishedTasks()).toMatchObject([{ isFinished: true, isFailed: false, error: null }])
    expect(t.emitted('episode_download_finished')).toMatchObject([{ episodeDisplayTitle: 'One', isFinished: true, failed: false }])
    expect(t.emits().map(([event, data]) => [event, data.episodeDisplayTitle])).toEqual([
      ['episode_download_started', 'One'],
      ['episode_download_queued', 'Two'],
      ['episode_download_finished', 'One'],
      ['episode_download_started', 'Two']
    ])
    expect(lines('info')).toEqual(['[PodcastManager] Successfully downloaded podcast episode "One"'])
    expect(t.queueDetails()).toMatchObject({ currentDownload: { episodeDisplayTitle: 'Two' }, queue: [] })
  })

  test('the watcher ignores the item folder and the target path while downloading', async () => {
    const t = setup()
    const item = await tempItem()
    t.service.downloadEpisodes(item, [episode('/1.mp3', 'One')])
    await t.idle()
    const target = join(item.path!, 'One.mp3')
    const sequence = t.calls.map((c) => (c.port === 'watcher' ? [c.method, c.args[0]] : [c.method, c.port === 'realtime' ? c.args[0] : '']))
    expect(sequence).toEqual([
      ['createAndAddTask', ''],
      ['emitter', 'episode_download_started'],
      ['addIgnoreDir', item.path],
      ['ignoreDownloadingPath', target],
      ['taskFinished', ''],
      ['emitter', 'episode_download_finished'],
      ['removeIgnoreDir', item.path],
      ['unignoreDownloadingPath', target]
    ])
    expect(t.runs[0]!.callsBefore).toBe(4) // both set before ffmpeg runs
  })

  test('a target file that exists gets appendRandomId (two episodes with one title)', async () => {
    const t = setup()
    const item = await tempItem()
    t.service.downloadEpisodes(item, [episode('/1.mp3', 'News'), episode('/2.mp3', 'News')])
    await t.idle()
    const [first, second] = t.emitted('episode_download_finished')
    expect(first).toMatchObject({ appendRandomId: false, failed: false })
    expect(second).toMatchObject({ appendRandomId: true, failed: false })
    expect(t.adds.map((a) => a.target)).toEqual([join(item.path!, 'News.mp3'), join(item.path!, `News (${second!.id}).mp3`)])
    expect((await readdir(item.path!)).sort()).toEqual([`News (${second!.id}).mp3`, 'News.mp3'])
  })

  test('a missing item folder is created', async () => {
    const t = setup()
    const path = join((await tempItem()).path!, 'Gone')
    t.service.downloadEpisodes(podcastItem({}, path), [episode('/1.mp3', 'One')])
    await t.idle()
    expect(lines('warn')).toEqual([`[PodcastManager] Podcast episode download: Podcast folder no longer exists at "${path}" - Creating it`])
    expect(await readdir(path)).toEqual(['One.mp3'])
  })

  test('a podcast deleted while its episode was queued: the download fails, its folder is not created again', async () => {
    const t = setup()
    const path = join((await tempItem()).path!, 'Gone')
    t.service.downloadEpisodes({ ...podcastItem({}, path), id: 'gone' }, [episode('/1.mp3', 'One')])
    await t.idle()
    expect(await readdir(join(path, '..'))).toEqual([])
    expect(requests).toEqual([])
    expect(lines('error')).toEqual(['[PodcastManager] Podcast episode download: library item was not found gone'])
    expect(t.finishedTasks()).toMatchObject([{ isFailed: true, errorKey: 'MessageTaskFailed' }])
    expect(t.emitted('episode_download_finished')).toMatchObject([{ failed: true }])
  })

  test('ffmpeg failure retries untagged to the same path', async () => {
    const t = setup({ runs: [1] })
    const item = await tempItem()
    t.service.downloadEpisodes(item, [episode('/1.mp3', 'One')])
    await t.idle()
    expect(requests).toEqual(['/1.mp3', '/1.mp3'])
    expect(t.adds).toEqual([{ target: join(item.path!, 'One.mp3'), content: 'episode bytes' }])
    expect(lines('info')).toContain('[PodcastManager] Retrying episode download without tagging')
    expect(t.emitted('episode_download_finished')).toMatchObject([{ failed: false }])
  })

  test('a file that cannot be added is removed, retried untagged once, removed again, and the task fails', async () => {
    const t = setup({ added: [false, false] })
    const item = await tempItem()
    t.service.downloadEpisodes(item, [episode('/1.mp3', 'One')])
    await t.idle()
    expect(t.adds.map((a) => a.content)).toEqual(['tagged', 'episode bytes'])
    expect(lines('error')).toEqual(Array(2).fill('[PodcastManager] Failed to scan and add podcast episode audio file - removing file'))
    expect(await readdir(item.path!)).toEqual([])
    expect(t.finishedTasks()).toMatchObject([{ isFailed: true, error: 'Failed', errorKey: 'MessageTaskFailed' }])
    expect(t.emitted('episode_download_finished')).toMatchObject([{ isFinished: true, failed: true }])
  })

  test('a request error is not retried and fails the task, then the next one starts', async () => {
    const t = setup()
    t.service.downloadEpisodes(await tempItem(), [episode('/404.mp3', 'One'), episode('/2.mp3', 'Two')])
    await t.idle()
    expect(requests).toEqual(['/404.mp3', '/404.mp3', '/2.mp3']) // the two User-Agents, no untagged retry
    expect(t.finishedTasks()).toMatchObject([{ isFailed: true, errorKey: 'MessageTaskFailed' }, { isFailed: false }])
    expect(t.emitted('episode_download_finished')).toMatchObject([{ failed: true }, { failed: false }])
  })

  test('a download that breaks off adds no episode and fails, then the next one starts (upstream #5043)', async () => {
    const broken = await brokenFeed()
    try {
      const t = setup()
      const cut = rssEpisode({ title: 'One', enclosure: { url: broken.url('/dropped.mp3') } })
      t.service.downloadEpisodes(await tempItem(), [cut, episode('/2.mp3', 'Two')])
      await t.idle()
      expect(t.adds.map((a) => basename(a.target))).toEqual(['Two.mp3'])
      expect(t.finishedTasks()).toMatchObject([{ isFailed: true, errorKey: 'MessageTaskFailed' }, { isFailed: false }])
      expect(t.emitted('episode_download_finished')).toMatchObject([{ failed: true }, { failed: false }])
    } finally {
      broken.stop()
    }
  })

  test.each([
    ['the untagged retry breaks off too', '/dropped.mp3', 1],
    ['ffmpeg fails and the retry gets an error status', '/then-404.mp3', 1]
  ])('a failed download leaves no file behind: %s (upstream #1977)', async (_name, path, code) => {
    const broken = await brokenFeed()
    try {
      const t = setup({ runs: [code] })
      const item = await tempItem()
      await writeFile(join(item.path!, 'other.mp3'), 'mine')
      const source = path === '/dropped.mp3' ? broken.url(path) : url(path)
      t.service.downloadEpisodes(item, [rssEpisode({ title: 'One', enclosure: { url: source } })])
      await t.idle()
      expect(t.emitted('episode_download_finished')).toMatchObject([{ failed: true }])
      expect(await readdir(item.path!)).toEqual(['other.mp3'])
    } finally {
      broken.stop()
    }
  })

  test.each(['One', 'x'.repeat(300)])('a failed download never touches the file of an earlier episode with the same title (upstream #1977, %#)', async (title) => {
    const t = setup({ runs: [0, 1], added: [true, false, false] })
    const item = await tempItem()
    t.service.downloadEpisodes(item, [episode('/1.mp3', title), episode('/then-404.mp3', title), episode('/2.mp3', title)])
    await t.idle()
    expect(t.emitted('episode_download_finished').map((d) => d.failed)).toEqual([false, true, true])
    expect(await readdir(item.path!)).toEqual([basename(t.adds[0]!.target)])
    expect(await readFile(t.adds[0]!.target, 'utf8')).toBe('tagged')
  })

  test('a path that cannot be read as free is never written to: a dangling symlink stays as it is (upstream #1977)', async () => {
    const t = setup()
    const item = await tempItem()
    const target = join(item.path!, 'gone', 'elsewhere.mp3')
    await symlink(target, join(item.path!, 'One.mp3'))
    t.service.downloadEpisodes(item, [episode('/1.mp3', 'One')])
    await t.idle()
    const [finished] = t.emitted('episode_download_finished')
    expect(finished).toMatchObject({ appendRandomId: true, failed: false })
    expect((await readdir(item.path!)).sort()).toEqual([`One (${finished!.id}).mp3`, 'One.mp3'])
    expect(await readlink(join(item.path!, 'One.mp3'))).toBe(target)
  })

  test('an unexpected throw is logged, fails that download and does not block the queue; the complete file stays', async () => {
    const boom = new Error('boom')
    const t = setup({ added: [boom] })
    const item = await tempItem()
    t.service.downloadEpisodes(item, [episode('/1.mp3', 'One'), episode('/2.mp3', 'Two')])
    await t.idle()
    expect(log.error.mock.calls).toEqual([['[PodcastManager] Podcast Episode download failed', boom]])
    expect((await readdir(item.path!)).sort()).toEqual(['One.mp3', 'Two.mp3'])
    expect(t.emitted('episode_download_finished')).toMatchObject([{ failed: true }, { failed: false }])
  })

  test.each([
    ['tasks', 'taskFinished'],
    ['realtime', 'emitter'],
    ['watcher', 'removeIgnoreDir'],
    ['watcher', 'unignoreDownloadingPath']
  ] as const)('a throw in %s.%s after a download is logged as such; the watcher stops ignoring both paths and the next one starts', async (port, method) => {
    const boom = new Error('boom')
    const t = setup()
    const removeIgnoreDir = spyOn(t.ports.watcher, 'removeIgnoreDir')
    const unignore = spyOn(t.ports.watcher, 'unignoreDownloadingPath')
    const item = await tempItem()
    const target = t.ports[port] as unknown as Record<string, (...args: unknown[]) => unknown>
    const original = target[method]!
    let thrown = false
    target[method] = (...args) => {
      const result = original(...args)
      if (thrown || (method === 'emitter' && args[0] !== 'episode_download_finished')) return result
      thrown = true
      throw boom
    }
    t.service.downloadEpisodes(item, [episode('/1.mp3', 'One'), episode('/2.mp3', 'Two')])
    await until(() => t.adds.length === 2)
    await t.idle()
    expect(log.error.mock.calls).toEqual([['[PodcastManager] Failed to finish up after the download of podcast episode "One"', boom]])
    expect(removeIgnoreDir.mock.calls).toEqual([[item.path!], [item.path!]])
    expect(unignore.mock.calls).toEqual([[join(item.path!, 'One.mp3')], [join(item.path!, 'Two.mp3')]])
    expect(t.emitted('episode_download_finished').at(-1)).toMatchObject({ episodeDisplayTitle: 'Two', failed: false })
  })
})

describe('stop', () => {
  /** Stops within 1 s and shows that nothing was emitted, finished, started or requested afterwards. */
  async function expectQuietStop(t: ReturnType<typeof setup>) {
    const [callsBefore, requestsBefore] = [t.calls.length, requests.length]
    const start = Date.now()
    await t.service.stop()
    expect(Date.now() - start).toBeLessThan(1000)
    await Bun.sleep(50)
    expect(t.calls.slice(callsBefore)).toEqual([])
    expect(requests.slice(requestsBefore)).toEqual([])
    expect(t.queueDetails()).toEqual({ currentDownload: undefined, queue: [] })
  }

  test('aborts the running ffmpeg: no retry, no event, nothing dequeued; later downloads are refused', async () => {
    const t = setup({ runs: ['hang'] })
    const item = await tempItem()
    t.service.downloadEpisodes(item, [episode('/endless.mp3'), episode('/2.mp3')])
    await until(() => t.runs.length === 1)
    await expectQuietStop(t)
    expect(t.runs).toMatchObject([{ aborted: true }])
    expect(await readdir(item.path!)).toEqual([]) // half an episode would be added by a later scan

    const calls = t.calls.length
    t.service.downloadEpisodes(item, [episode('/3.mp3')])
    expect(t.calls).toHaveLength(calls)
    expect(t.service.currentDownload()).toBeNull()
  })

  test('aborts a request that is still waiting for its response', async () => {
    const t = setup()
    t.service.downloadEpisodes(await tempItem(), [episode('/silent.mp3'), episode('/2.mp3')])
    await until(() => requests.length === 1)
    await expectQuietStop(t)
    expect(t.runs).toEqual([]) // ffmpeg never ran
  })

  test('aborts the untagged retry and removes its partial file', async () => {
    const t = setup({ runs: [1] })
    const item = await tempItem()
    t.service.downloadEpisodes(item, [episode('/then-endless.mp3', 'One'), episode('/2.mp3')])
    await until(() => requests.length === 2)
    await Bun.sleep(50) // into the body
    await expectQuietStop(t)
    expect(t.adds).toEqual([])
    expect(await readdir(item.path!)).toEqual([])
  })

  test('removes only the file of the cut download, not the one that was there before', async () => {
    const t = setup({ runs: ['hang'] })
    const item = await tempItem()
    await writeFile(join(item.path!, 'One.mp3'), 'mine')
    t.service.downloadEpisodes(item, [episode('/endless.mp3', 'One')])
    await until(() => t.runs.length === 1)
    await expectQuietStop(t)
    expect(await readdir(item.path!)).toEqual(['One.mp3'])
    expect(await readFile(join(item.path!, 'One.mp3'), 'utf8')).toBe('mine')
  })

  test('storage that hangs while the partial file is removed does not hold up the stop', async () => {
    const remove = spyOn(fsPromises, 'rm').mockImplementation(() => new Promise(() => {}))
    try {
      const t = setup({ runs: ['hang'] })
      t.service.downloadEpisodes(await tempItem(), [episode('/endless.mp3')])
      await until(() => t.runs.length === 1)
      const start = Date.now()
      await t.service.stop()
      expect(remove).toHaveBeenCalledTimes(1)
      expect(Date.now() - start).toBeLessThan(3000)
    } finally {
      remove.mockRestore()
    }
  })

  test('waits for an episode being added, then emits nothing', async () => {
    const adding = Promise.withResolvers<boolean>()
    const t = setup({ added: [adding.promise] })
    t.service.downloadEpisodes(await tempItem(), [episode('/1.mp3'), episode('/2.mp3')])
    await until(() => t.adds.length === 1)
    setTimeout(() => adding.resolve(true), 100)
    await expectQuietStop(t)
  })

  test.each([
    ['tagged', 0],
    ['untagged', 1]
  ])('a complete %s file stays when the stop cuts the adding of the episode', async (_name, code) => {
    const adding = Promise.withResolvers<boolean>()
    const t = setup({ runs: [code], added: [adding.promise] })
    const item = await tempItem()
    t.service.downloadEpisodes(item, [episode('/1.mp3', 'One')])
    await until(() => t.adds.length === 1)
    setTimeout(() => adding.resolve(false), 50)
    await expectQuietStop(t)
    expect(await readdir(item.path!)).toEqual(['One.mp3'])
  })

  test('a complete tagged file stays when the stop comes as ffmpeg finishes', async () => {
    let stopping: Promise<void> | undefined
    const t = setup({ onExit: () => (stopping = t.service.stop()) })
    const item = await tempItem()
    t.service.downloadEpisodes(item, [episode('/1.mp3', 'One')])
    await until(() => stopping !== undefined)
    await stopping
    expect(t.adds).toEqual([])
    expect(await readdir(item.path!)).toEqual(['One.mp3'])
  })

  test('an idle service starts and stops at once', async () => {
    const t = setup()
    await t.service.start()
    await expectQuietStop(t)
  })
})
