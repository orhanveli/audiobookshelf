import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from 'bun:test'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig } from '../../src/config'
import { logger } from '../../src/lib/logger'
import * as safeFetchModule from '../../src/lib/safe-fetch'
import { FfmpegRunner, parseProgress, type FfmpegResult, type FfmpegRunOptions } from '../../src/media/ffmpeg'
import { downloadFile, downloadPodcastEpisode, episodeDownloadArgs, type DownloadNet } from '../../src/podcasts/download-episode'
import { PodcastEpisodeDownload } from '../../src/podcasts/episode-download'
import { brokenFeed, podcastItem, rssEpisode, type BrokenFeed } from './download-fixtures'
import { legacyEpisodeDownloadArgs } from './legacy-ffmpeg-args'

const UA_ITMS = 'audiobookshelf (+https://audiobookshelf.org; like iTMS)'
const UA_PLAIN = 'audiobookshelf (+https://audiobookshelf.org)'
const TINY_MP3 = join(import.meta.dir, '../fixtures/media/tiny.mp3')

type Seen = { path: string; ua: string | null; accept: string | null }
const seen: Seen[] = []
let feed: ReturnType<typeof Bun.serve>
beforeAll(() => {
  feed = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(req) {
      const url = new URL(req.url)
      const ua = req.headers.get('user-agent')
      seen.push({ path: url.pathname, ua, accept: req.headers.get('accept') })
      if (url.pathname === '/itms-403.mp3') return ua === UA_ITMS ? new Response('no', { status: 403 }) : new Response(`body for ${ua}`)
      if (url.pathname === '/404.mp3') return new Response('gone', { status: 404 })
      if (url.pathname === '/to-https.mp3') return new Response(null, { status: 302, headers: { location: 'https://private.test/x.mp3' } })
      if (url.pathname === '/tiny.mp3') return new Response(Bun.file(TINY_MP3))
      if (url.pathname === '/slow.mp3') return new Response(new ReadableStream({ start(c) { c.enqueue(new Uint8Array(10)) } })) // never ends
      return new Response('episode bytes', { headers: { 'content-length': '13' } })
    }
  })
})
afterAll(() => feed.stop(true))
afterEach(() => void (seen.length = 0))

const OPEN: DownloadNet = { ssrf: { disabled: true, whitelist: [], expProxySupport: false }, podcastDownloadTimeout: 30000 }
const GUARDED: DownloadNet = { ...OPEN, ssrf: { disabled: false, whitelist: [], expProxySupport: false } }
/** Guarded, with the loopback stub standing in for a public host. */
const GUARDED_PUBLIC: DownloadNet = { ...GUARDED, hooks: { isBlocked: () => false } }
const feedUrl = (path: string) => `http://127.0.0.1:${feed.port}${path}`
const download = (path: string, ep = {}, item = podcastItem()) => PodcastEpisodeDownload.create(rssEpisode({ enclosure: { url: feedUrl(path), length: '13000' }, ...ep }), item, false, null)

/** A runner that records each run, reads its stdin to the end, replays `stderr` through the callbacks and answers `result`. */
function fakeRunner(result: Partial<FfmpegResult> = {}, stderr: string[] = []) {
  const runs: { args: string[]; opts: FfmpegRunOptions; stdin: string }[] = []
  const runner = {
    async ffmpeg(args: string[], opts: FfmpegRunOptions = {}): Promise<FfmpegResult> {
      opts.onStart?.(`ffmpeg ${args.join(' ')}`)
      const stdin = opts.stdin ? await new Response(opts.stdin).text() : ''
      runs.push({ args, opts, stdin })
      for (const line of stderr) {
        opts.onStderrLine?.(line)
        const progress = parseProgress(line)
        if (progress) opts.onProgress?.(progress)
      }
      return { code: 0, signal: null, killed: false, stderrTail: stderr.slice(-20), ...result }
    }
  } as unknown as FfmpegRunner
  return { runner, runs }
}

/** Legacy's arguments with this server's differences: `album_artist` after `artist-sort` (upstream #5886), the fixture's date as ISO 8601 (upstream #4453), the temporary name. */
function expectedArgs(dl: PodcastEpisodeDownload): string[] {
  const args = legacyEpisodeDownloadArgs(dl).map((arg) => arg.replace(/^((?:release)?date)=Tue, 01 Oct 2024 10:00:00 GMT$/, '$1=2024-10-01T10:00:00Z'))
  const artistSort = args.find((arg) => arg.startsWith('artist-sort='))
  args[args.length - 1] = dl.tempPath // legacy writes to the final name
  if (artistSort) args.splice(args.indexOf(artistSort) + 1, 0, '-metadata', artistSort.replace('artist-sort', 'album_artist'))
  return args
}

describe('episodeDownloadArgs equals legacy\'s fluent arguments plus album_artist and ISO dates', () => {
  test('a full episode: every tag, genres joined with ;', () => {
    const dl = download('/a.mp3')
    expect(episodeDownloadArgs(dl)).toEqual(expectedArgs(dl))
    expect(episodeDownloadArgs(dl)).toContain('genre=A;B')
  })
  test('an episode with no optional fields: only truthy tags, in legacy\'s key order', () => {
    const bare = { title: 'T', enclosure: { url: 'https://feed.test/x.mp3' } } as never
    const dl = PodcastEpisodeDownload.create(bare, podcastItem({ author: null, genres: [], language: null, itunesId: null, podcastType: null }), false, null)
    expect(episodeDownloadArgs(dl)).toEqual(expectedArgs(dl))
  })
  test('a description of 10 001 characters is trimmed to 10 000 with legacy\'s warning', () => {
    const warn = spyOn(logger, 'warn').mockImplementation(() => {})
    try {
      const dl = download('/a.mp3', { description: 'x'.repeat(10001) })
      const args = episodeDownloadArgs(dl)
      expect(args).toEqual(expectedArgs(dl))
      expect(args).toContain(`comment=${'x'.repeat(10000)}`)
      expect(warn.mock.calls).toEqual([['[ffmpegHelpers] Episode download tag "comment" is too long (10001 characters) - trimming it down']])
    } finally {
      warn.mockRestore()
    }
  })
  test.each([
    ['Tue, 04 Nov 2025 19:59:59 +0100', '2025-11-04T18:59:59Z'],
    ['Tue, 04 Nov 2025 19:59:59 EST', '2025-11-05T00:59:59Z'],
    ['2025-11-04', '2025-11-04T00:00:00Z'],
    ['some day', 'some day']
  ])('the pubDate %p is written as %p', (pubDate, written) => {
    const args = episodeDownloadArgs(download('/a.mp3', { pubDate }))
    expect(args.filter((arg) => /^(release)?date=/.test(arg))).toEqual([`date=${written}`, `releasedate=${written}`])
  })
  test('without a pubDate no date is written', () => {
    for (const pubDate of [null, '', undefined]) expect(episodeDownloadArgs(download('/a.mp3', { pubDate: pubDate as never })).filter((arg) => /^(release)?date=/.test(arg))).toEqual([])
  })
  test('a title with quotes, non-ASCII, # and a dash, in a folder starting with -', () => {
    const dl = download('/a.mp3', { title: "it's ü #1 -x" }, podcastItem({}, '/podcasts/-Show'))
    expect(episodeDownloadArgs(dl)).toEqual(expectedArgs(dl))
    expect(episodeDownloadArgs(dl).at(-1)).toBe("/podcasts/-Show/.it's ü #1 -x.download.mp3")
  })
})

describe('downloadPodcastEpisode', () => {
  test('the first User-Agent that connects wins', async () => {
    const { runner, runs } = fakeRunner()
    const dl = download('/itms-403.mp3')
    const fetchOk = spyOn(safeFetchModule, 'safeFetchOk')
    try {
      expect(await downloadPodcastEpisode(dl, runner, { ...OPEN, podcastDownloadTimeout: 12345 })).toEqual({ success: true })
      expect(fetchOk.mock.calls.map((c) => c[1].timeoutMs)).toEqual([12345, 12345])
    } finally {
      fetchOk.mockRestore()
    }
    expect(seen.map((s) => [s.ua, s.accept])).toEqual([[UA_ITMS, '*/*'], [UA_PLAIN, '*/*']])
    expect(runs).toHaveLength(1)
    expect(runs[0]!.stdin).toBe(`body for ${UA_PLAIN}`)
    expect(runs[0]!.args).toEqual(episodeDownloadArgs(dl))
  })

  test('both User-Agents failing is a request error, ffmpeg never runs', async () => {
    const warn = spyOn(logger, 'warn').mockImplementation(() => {})
    const error = spyOn(logger, 'error').mockImplementation(() => {})
    try {
      const { runner, runs } = fakeRunner()
      const dl = download('/404.mp3')
      expect(await downloadPodcastEpisode(dl, runner, OPEN)).toEqual({ success: false, isRequestError: true })
      expect(warn.mock.calls).toEqual([
        [`[ffmpegHelpers] Failed to download podcast episode with User-Agent "${UA_ITMS}" for url "${dl.url}"`, 'Request failed with status code 404'],
        [`[ffmpegHelpers] Failed to download podcast episode with User-Agent "${UA_PLAIN}" for url "${dl.url}"`, 'Request failed with status code 404']
      ])
      expect(error.mock.calls.map((c) => c[0])).toEqual([`[ffmpegHelpers] All User-Agent attempts failed for url "${dl.url}"`])

      // SSRF: guarded, loopback not whitelisted
      expect(await downloadPodcastEpisode(download('/a.mp3'), runner, GUARDED)).toEqual({ success: false, isRequestError: true })
      expect(String(warn.mock.calls.at(-1)![1])).toBe('Call to 127.0.0.1 is blocked.')
      // a redirect to the other protocol is followed (upstream #5230), its address checked like every other
      const lookup = async () => [{ address: '10.0.0.1', family: 4 }]
      const hooks = { lookup, isBlocked: (ip: string) => ip === '10.0.0.1' }
      expect(await downloadPodcastEpisode(download('/to-https.mp3'), runner, { ...GUARDED, hooks })).toEqual({ success: false, isRequestError: true })
      expect(warn.mock.calls.at(-1)![1]).toBe('Call to 10.0.0.1 is blocked.')
      expect(runs).toHaveLength(0)
    } finally {
      warn.mockRestore()
      error.mockRestore()
    }
  })

  test('ffmpeg exit 0 is success; a non-zero exit or a kill is { success: false } with fluent\'s error and the stderr dump', async () => {
    const error = spyOn(logger, 'error').mockImplementation(() => {})
    try {
      const ok = fakeRunner({ code: 0 }, ['line a'])
      expect(await downloadPodcastEpisode(download('/a.mp3'), ok.runner, GUARDED_PUBLIC)).toEqual({ success: true })
      expect(ok.runs[0]!.stdin).toBe('episode bytes')
      expect(error).not.toHaveBeenCalled()

      const dl = download('/a.mp3')
      const failed = fakeRunner({ code: 1 }, ['[mp3 @ 0x1] header', 'pipe:0: Invalid data found when processing input'])
      expect(await downloadPodcastEpisode(dl, failed.runner, OPEN)).toEqual({ success: false })
      expect(error.mock.calls).toEqual([
        ['[FfmpegHelpers] downloadPodcastEpisode: Error Error: ffmpeg exited with code 1: pipe:0: Invalid data found when processing input'],
        [`Full stderr dump for episode url "${dl.url}": [mp3 @ 0x1] header\npipe:0: Invalid data found when processing input`]
      ])

      error.mockClear()
      const killed = fakeRunner({ code: null, signal: 'SIGKILL', killed: true })
      expect(await downloadPodcastEpisode(dl, killed.runner, OPEN)).toEqual({ success: false })
      expect(error.mock.calls).toEqual([['[FfmpegHelpers] downloadPodcastEpisode: Error Error: ffmpeg was killed with signal SIGKILL']])
    } finally {
      error.mockRestore()
    }
  })

  test('logs the command, the progress estimate and completion at debug', async () => {
    const debug = spyOn(logger, 'debug').mockImplementation(() => {})
    try {
      const dl = download('/a.mp3')
      const { runner } = fakeRunner({}, ['size=    6kB time=00:00:01.00 bitrate= 1.0kbits/s speed=1x', 'size=N/A time=00:00:02.00 bitrate=N/A speed=1x'])
      await downloadPodcastEpisode(dl, runner, OPEN)
      expect(debug.mock.calls.map((c) => c[0])).toEqual([
        `[ffmpegHelpers] Successfully connected with User-Agent: ${UA_ITMS}`,
        `[FfmpegHelpers] downloadPodcastEpisode: Cmd: ffmpeg ${episodeDownloadArgs(dl).join(' ')}`,
        `[FfmpegHelpers] downloadPodcastEpisode: Progress estimate 46% (6 KB) for "${dl.url}"`,
        `[FfmpegHelpers] downloadPodcastEpisode: Progress estimate 0% (N/A KB) for "${dl.url}"`,
        '[FfmpegHelpers] downloadPodcastEpisode: Complete'
      ])
    } finally {
      debug.mockRestore()
    }
  })

  test('an aborted signal aborts the fetch and the ffmpeg run', async () => {
    const warn = spyOn(logger, 'warn').mockImplementation(() => {})
    const error = spyOn(logger, 'error').mockImplementation(() => {})
    try {
      // during ffmpeg: the runner gets a signal that follows the caller's
      const controller = new AbortController()
      let runnerSignal: AbortSignal | undefined
      const runner = {
        async ffmpeg(_args: string[], opts: FfmpegRunOptions): Promise<FfmpegResult> {
          runnerSignal = opts.signal
          const reading = new Response(opts.stdin).text().catch((e) => e)
          controller.abort()
          expect(opts.signal!.aborted).toBe(true)
          expect(await reading).toBeInstanceOf(Error) // the body of the never-ending response is torn down
          return { code: null, signal: 'SIGKILL', killed: true, stderrTail: [] }
        }
      } as unknown as FfmpegRunner
      expect(await downloadPodcastEpisode(download('/slow.mp3'), runner, OPEN, controller.signal)).toEqual({ success: false })
      expect(runnerSignal).toBeDefined()

      // before the fetch: no request leaves, ffmpeg never runs
      const { runner: never, runs } = fakeRunner()
      error.mockClear()
      warn.mockClear()
      expect(await downloadPodcastEpisode(download('/a.mp3'), never, OPEN, AbortSignal.abort())).toEqual({ success: false, isRequestError: true })
      expect(runs).toHaveLength(0)
      expect(warn).toHaveBeenCalledTimes(1) // one User-Agent tried
      expect(error).not.toHaveBeenCalled()
      expect(seen.filter((s) => s.path === '/a.mp3')).toHaveLength(0)
    } finally {
      warn.mockRestore()
      error.mockRestore()
    }
  })
})

describe('downloadFile', () => {
  test('writes the body to the path with the plain User-Agent and timeoutMs 30000', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'abs-dl-'))
    const fetchOk = spyOn(safeFetchModule, 'safeFetchOk')
    try {
      await downloadFile(feedUrl('/a.mp3'), join(dir, 'a.mp3'), { ...OPEN, podcastDownloadTimeout: 50 })
      expect(fetchOk.mock.calls.map((c) => c[1].timeoutMs)).toEqual([30000])
    } finally {
      fetchOk.mockRestore()
    }
    expect(await readFile(join(dir, 'a.mp3'), 'utf8')).toBe('episode bytes')
    expect(seen.map((s) => s.ua)).toEqual([UA_PLAIN])
  })

  test('rejects a non-2xx with axios\'s text and logs legacy\'s line', async () => {
    const error = spyOn(logger, 'error').mockImplementation(() => {})
    try {
      const path = join(await mkdtemp(join(tmpdir(), 'abs-dl-')), 'x.mp3')
      const rejection = await downloadFile(feedUrl('/404.mp3'), path, OPEN).catch((e) => e)
      expect(rejection.message).toBe('Request failed with status code 404')
      expect(error.mock.calls).toEqual([[`[fileUtils] Failed to download file "${path}"`, rejection]])
      expect(await Bun.file(path).exists()).toBe(false)
    } finally {
      error.mockRestore()
    }
  })

  test('uses an idle timeout of 30 s, not podcastDownloadTimeout', async () => {
    // a 50 ms podcastDownloadTimeout does not cut a body that pauses for 200 ms
    const pausing = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: () => new Response(new ReadableStream({ async start(c) { c.enqueue(new TextEncoder().encode('a')); await Bun.sleep(200); c.enqueue(new TextEncoder().encode('b')); c.close() } }))
    })
    try {
      const path = join(await mkdtemp(join(tmpdir(), 'abs-dl-')), 'p.mp3')
      await downloadFile(`http://127.0.0.1:${pausing.port}/p.mp3`, path, { ...OPEN, podcastDownloadTimeout: 50 })
      expect(await readFile(path, 'utf8')).toBe('ab')
    } finally {
      pausing.stop(true)
    }
  })
})

describe('a download that breaks off (upstream #5043, #4820)', () => {
  let raw: BrokenFeed
  beforeAll(async () => void (raw = await brokenFeed()))
  afterAll(() => raw.stop())
  /** ffmpeg takes a broken stdin for the end of the input and exits 0. */
  const tolerant = () =>
    ({
      async ffmpeg(_args: string[], opts: FfmpegRunOptions): Promise<FfmpegResult> {
        await new Response(opts.stdin).arrayBuffer().catch(() => {})
        return { code: 0, signal: null, killed: false, stderrTail: [] }
      }
    }) as unknown as FfmpegRunner
  const modes = [['guarded', GUARDED_PUBLIC], ['filter off', OPEN]] as const

  for (const [mode, net] of modes) {
    test.each(['/dropped.mp3', '/reset.mp3', '/stalled.mp3', '/chunked-dropped.mp3'])(`%s is a failed download although ffmpeg exits 0 (${mode})`, async (path) => {
      const error = spyOn(logger, 'error').mockImplementation(() => {})
      try {
        const dl = download(path, { enclosure: { url: raw.url(path) } })
        expect(await downloadPodcastEpisode(dl, tolerant(), { ...net, podcastDownloadTimeout: 300 })).toEqual({ success: false })
        expect(error.mock.calls.map((c) => c[0])).toEqual([expect.stringMatching(/^\[FfmpegHelpers\] downloadPodcastEpisode: Error Error: Input stream error: ./)])
      } finally {
        error.mockRestore()
      }
    })

    // The end of the connection is the end of such a body, so a break cannot be told from the end; a surplus is never read
    test.each(['/no-length.mp3', '/short-length.mp3'])(`%s ends without an error: complete (${mode})`, async (path) => {
      expect(await downloadPodcastEpisode(download(path, { enclosure: { url: raw.url(path) } }), tolerant(), net)).toEqual({ success: true })
    })

    test.each(['/dropped.mp3', '/reset.mp3', '/chunked-dropped.mp3'])(`the untagged retry rejects %s (${mode})`, async (path) => {
      const target = join(await mkdtemp(join(tmpdir(), 'abs-dl-')), 'x.mp3')
      expect(await downloadFile(raw.url(path), target, net).catch((e) => e)).toBeInstanceOf(Error)
    })
  }
})

describe('real run', () => {
  const runner = new FfmpegRunner({ config: loadConfig({ FFMPEG_PATH: process.env.FFMPEG_PATH, FFPROBE_PATH: process.env.FFPROBE_PATH }) })
  test.skipIf(!process.env.FFMPEG_PATH && !Bun.which('ffmpeg'))('the episode is written with its tags', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'abs-dl-'))
    const dl = download('/tiny.mp3', {}, podcastItem({}, dir))
    expect(await downloadPodcastEpisode(dl, runner, OPEN)).toEqual({ success: true })
    const probe = (await runner.ffprobeJson(dl.tempPath)) as { format: { tags: Record<string, string> } }
    expect(probe.format.tags).toMatchObject({ album: 'Show', artist: 'Host', album_artist: 'Host', date: '2024-10-01T10:00:00Z', title: 'Episode 1', podcast: '1' })
  }, 20000) // the first exec of a freshly copied ffmpeg binary on macOS (Gatekeeper scan) took over 5 s once; CI is Linux
})
