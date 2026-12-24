// A scan and an episode download of one podcast at the same time: the real download service, scanner, ffmpeg and ffprobe.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, spyOn, test } from 'bun:test'
import { copyFile, mkdir, mkdtemp, readdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { libraries, libraryFolders, libraryItems } from '../../src/db/schema'
import type { ScanService } from '../../src/scanner/scan-service'
import { defaultLibrarySettings } from '../../src/services/libraries/writes'
import type { PodcastItem } from '../../src/services/podcasts/check-new'
import { makeApp, useTempDir } from '../auth/helpers'
import { until } from '../helpers/until'
import { rssEpisode } from './download-fixtures'

useTempDir()
setDefaultTimeout(30_000)

const TINY = join(import.meta.dir, '../fixtures/media/tiny.mp3')
let feed: ReturnType<typeof Bun.serve>
/** Sends the first 70 %, and the rest once `finish` is called. */
let finish: () => void
let halfSent: Promise<void>
beforeAll(async () => {
  const bytes = await readFile(TINY)
  feed = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(req) {
      if (new URL(req.url).pathname !== '/paused.mp3') return new Response(bytes)
      const rest = Promise.withResolvers<void>()
      const sent = Promise.withResolvers<void>()
      finish = rest.resolve
      halfSent = sent.promise
      const cut = Math.floor(bytes.length * 0.7)
      return new Response(
        new ReadableStream({
          async start(out) {
            out.enqueue(new Uint8Array(bytes.subarray(0, cut)))
            sent.resolve()
            await rest.promise
            out.enqueue(new Uint8Array(bytes.subarray(cut)))
            out.close()
          }
        })
      )
    }
  })
})
afterAll(() => feed.stop(true))

/** A scanned podcast `Show` with one episode `01.mp3`, in a library of its own. */
async function setup() {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'abs-dl-scan-')))
  const show = join(dir, 'Show')
  await mkdir(show)
  await copyFile(TINY, join(show, '01.mp3'))
  const tools = Object.fromEntries(['FFMPEG_PATH', 'FFPROBE_PATH'].flatMap((name) => (process.env[name] ? [[name, process.env[name]!]] : [])))
  const { deps } = await makeApp({ env: { ...tools, DISABLE_SSRF_REQUEST_FILTER: '1' } })
  const { db, ports } = deps
  const [libraryId, now] = [crypto.randomUUID() as string, new Date()]
  await db.insert(libraries).values({ id: libraryId, name: 'Shows', mediaType: 'podcast', settings: defaultLibrarySettings('podcast'), createdAt: now, updatedAt: now })
  await db.insert(libraryFolders).values({ id: crypto.randomUUID(), path: dir, libraryId, createdAt: now, updatedAt: now })
  const scan = async (force = false) => ports.scan.scan((await deps.libraries.findByIdWithFolders(libraryId))!, force)
  await scan()
  const [row] = await db.select().from(libraryItems).where(eq(libraryItems.libraryId, libraryId))
  const item = async () => (await deps.libraryItems.getExpandedById(row!.id)) as PodcastItem
  return {
    deps,
    show,
    scan,
    item,
    download: async (path: string, title = 'New') => ports.podcastDownloads.downloadEpisodes(await item(), [rssEpisode({ title, enclosure: { url: `http://127.0.0.1:${feed.port}${path}` } })]),
    idle: () => until(() => ports.podcastDownloads.currentDownload() === null),
    /** The files of the episodes, of the item, and `numEpisodes`. */
    state: async () => {
      const { media, libraryFiles } = await item()
      const names = (list: Array<{ metadata: { filename: string } }>) => list.map((file) => file.metadata.filename).sort()
      return { episodes: names(media.podcastEpisodes.map((ep) => ep.audioFile!)), files: names(libraryFiles!), numEpisodes: media.numEpisodes }
    }
  }
}
const BOTH = { episodes: ['01.mp3', 'New.mp3'], files: ['01.mp3', 'New.mp3'], numEpisodes: 2 }

describe('a scan and an episode download of one podcast', () => {
  test('a library scan during the download does not add the half file; the episode is added once', async () => {
    const t = await setup()
    await t.download('/paused.mp3')
    await untilFiles(t.show, 2)
    await halfSent
    await Bun.sleep(200) // ffmpeg writes the first part
    await t.scan()
    expect(await t.state()).toEqual({ episodes: ['01.mp3'], files: ['01.mp3'], numEpisodes: 1 })
    finish()
    await t.idle()
    expect(await t.state()).toEqual(BOTH)
    await t.scan(true)
    expect(await t.state()).toEqual(BOTH)
    expect((await readdir(t.show)).sort()).toEqual(['01.mp3', 'New.mp3'])
  })

  for (const kind of ['library', 'item'] as const) {
    test(`a download that ends while a scan of the ${kind} probes a file waits for it; no later scan adds the episode again`, async () => {
      const t = await setup()
      await copyFile(TINY, join(t.show, '02.mp3')) // for the scan to probe
      const [probing, go] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()]
      const { ffprobeJson } = t.deps.media
      const probe = spyOn(t.deps.media, 'ffprobeJson').mockImplementation(async (file) => {
        if (file.endsWith('02.mp3')) {
          probing.resolve()
          await go.promise
        }
        return ffprobeJson.call(t.deps.media, file)
      })
      try {
        const scan = kind === 'library' ? t.scan() : t.deps.ports.scan.scanLibraryItem((await t.item()).id)
        await probing.promise
        await t.download('/new.mp3')
        await until(() => probe.mock.calls.some(([file]) => file.includes('New')))
        await Bun.sleep(300) // enough to write the rows
        go.resolve()
        await Promise.all([scan, t.idle()])
        await t.scan()
        await t.scan(true)
        expect(await t.state()).toEqual({ episodes: ['01.mp3', '02.mp3', 'New.mp3'], files: ['01.mp3', '02.mp3', 'New.mp3'], numEpisodes: 3 })
      } finally {
        probe.mockRestore()
      }
    })
  }

  test('a scan that listed the folder before the episode got its name neither removes nor doubles it', async () => {
    const t = await setup()
    await copyFile(TINY, join(t.show, '02.mp3'))
    const { withLibraryItem } = t.deps.ports.scan as ScanService
    // The podcast is held while the library scan lists its folder; then the download goes first.
    const [held, go] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()]
    const holding = withLibraryItem.call(t.deps.ports.scan as ScanService, (await t.item()).id, () => (held.resolve(), go.promise))
    await held.promise
    const probe = spyOn(t.deps.media, 'ffprobeJson')
    await t.download('/new.mp3')
    await until(() => probe.mock.calls.length === 1)
    probe.mockRestore()
    await Bun.sleep(300)
    const scan = t.scan()
    await Bun.sleep(300)
    go.resolve()
    await Promise.all([holding, scan, t.idle()])
    expect((await t.state()).episodes).toContain('New.mp3')
    await t.scan()
    expect(await t.state()).toEqual({ episodes: ['01.mp3', '02.mp3', 'New.mp3'], files: ['01.mp3', '02.mp3', 'New.mp3'], numEpisodes: 3 })
  })

  test('a file that an episode has but the item does not list gets no second episode', async () => {
    const t = await setup()
    await t.deps.db.update(libraryItems).set({ libraryFiles: [] }).where(eq(libraryItems.id, (await t.item()).id))
    await t.scan()
    expect(await t.state()).toEqual({ episodes: ['01.mp3'], files: ['01.mp3'], numEpisodes: 1 })
  })

  test('the stop does not wait for a scan at the podcast; the complete file keeps for the next scan', async () => {
    const t = await setup()
    const [held, go] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()]
    const holding = t.deps.ports.scan.withLibraryItem((await t.item()).id, () => (held.resolve(), go.promise))
    await held.promise
    const probe = spyOn(t.deps.media, 'ffprobeJson')
    await t.download('/new.mp3')
    await until(() => probe.mock.calls.length === 1)
    probe.mockRestore()
    await Bun.sleep(300)
    const start = Date.now()
    await t.deps.background.downloads.stop()
    expect(Date.now() - start).toBeLessThan(1000)
    go.resolve()
    await holding
    await Bun.sleep(50)
    expect((await readdir(t.show)).sort()).toEqual(['01.mp3', 'New.mp3'])
    expect(await t.state()).toEqual({ episodes: ['01.mp3'], files: ['01.mp3'], numEpisodes: 1 })
    await t.scan()
    expect(await t.state()).toEqual(BOTH)
  })

  test('a dot file left by a crash is replaced by the next download of that name', async () => {
    const t = await setup()
    await writeFile(join(t.show, '.New.download.mp3'), 'half')
    await t.download('/new.mp3')
    await t.idle()
    expect(await t.state()).toEqual(BOTH)
    expect((await readdir(t.show)).sort()).toEqual(['01.mp3', 'New.mp3'])
  })

  test('the podcast deleted during the download: it fails, and no file stays', async () => {
    const t = await setup()
    await t.download('/paused.mp3')
    await untilFiles(t.show, 2)
    await t.deps.db.delete(libraryItems).where(eq(libraryItems.id, (await t.item()).id))
    finish()
    await t.idle()
    expect(await readdir(t.show)).toEqual(['01.mp3'])
  })
})

async function untilFiles(folder: string, count: number): Promise<void> {
  while ((await readdir(folder)).length < count) await Bun.sleep(5)
}
