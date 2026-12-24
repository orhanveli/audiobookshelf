import { describe, expect, setDefaultTimeout, spyOn, test } from 'bun:test'
import * as fsPromises from 'node:fs/promises'
import { cpSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { loadConfig } from '../../src/config'
import { FfmpegRunner, type FfmpegResult, type FfmpegRunOptions } from '../../src/media/ffmpeg'
import { ffMetadataObject } from '../../src/media-tools/ffmetadata'
import { MediaToolsService } from '../../src/media-tools/media-tools-service'
import * as originalFiles from '../../src/media-tools/original-files'
import type { Stream } from '../../src/media-tools/stream'
import type { PortContext } from '../../src/ports/context'
import { createPorts } from '../../src/ports/real'
import type { BookExpanded, LibraryItemExpanded } from '../../src/services/library-items'
import { newPlaybackSession } from '../../src/services/playback/sessions'
import type { AuthedUser } from '../../src/services/tokens'
import { logs, useTempDir } from '../auth/helpers'
import { fixtureItemIds, loadFixtureItem } from '../helpers/fixture-items'
import { recordingPorts } from '../helpers/recording-ports'
import { until } from '../helpers/until'

// @ts-expect-error legacy CommonJS, no types
const legacyProber = (await import('../../../legacy/server/utils/prober')).default as { rawProbe(file: string): Promise<unknown> }

setDefaultTimeout(30_000) // the first run of a cold ffprobe binary can take longer than Bun's 5 s

const TINY_M4B = join(import.meta.dir, '../fixtures/media/tiny-chapters.m4b')
const runner = new FfmpegRunner({ config: loadConfig({ FFMPEG_PATH: process.env.FFMPEG_PATH, FFPROBE_PATH: process.env.FFPROBE_PATH }) })
const plain = (x: unknown) => JSON.parse(JSON.stringify(x))

describe('MediaToolsService', () => {
  useTempDir()

  async function service() {
    const { deps, item } = await loadFixtureItem('book-solo')
    const ctx: PortContext = { ...deps, ports: () => deps.ports, deps: () => ({ ...deps, media: runner }) }
    return { tools: new MediaToolsService(ctx), item }
  }

  test('ffprobe deep-equals legacy prober.rawProbe of the same file', async () => {
    const { tools } = await service()
    expect(plain(await tools.ffprobe(TINY_M4B))).toEqual(plain(await legacyProber.rawProbe(TINY_M4B)))
  })

  test('metadataObject of fixture Book Solo equals ffMetadataObject(item, 1)', async () => {
    const { tools, item } = await service()
    expect(await tools.metadataObject(item)).toEqual(ffMetadataObject(item, 1))
  })

  test('nothing is encoding or embedding at first', async () => {
    const { tools, item } = await service()
    expect(tools.isEncoding(item.id)).toBe(false)
    expect(tools.isEmbedding(item.id)).toBe(false)
  })

  describe('the mediaTools slot', () => {
    const user = { id: 'user-1' } as AuthedUser

    /** The production services on recording ports; `media` replaces the runner. Both books are copies, so no fixture file is touched. */
    async function slots(media: FfmpegRunner) {
      const { deps, item: solo } = await loadFixtureItem('book-solo')
      const book = (await deps.libraryItems.getExpandedById(fixtureItemIds().book1))!
      for (const item of [solo, book]) copyToTemp(item, deps.config.metadataPath)
      mkdirSync(join(deps.config.metadataPath, 'cache/items'), { recursive: true })
      const { ports: recording, calls } = recordingPorts()
      const ctx: PortContext = { ...deps, ports: () => recording, deps: () => ({ ...deps, media }) }
      return { ...createPorts(ctx), calls, solo, book, metadataPath: deps.config.metadataPath }
    }

    function copyToTemp(item: LibraryItemExpanded, metadataPath: string): void {
      const dir = mkdtempSync(join(dirname(metadataPath), 'book-'))
      item.path = dir
      item.isFile = false
      const media = item.media as BookExpanded
      media.coverPath = null
      for (const file of media.audioFiles!) {
        const path = join(dir, file.metadata.filename)
        cpSync(TINY_M4B, path)
        file.metadata = { ...file.metadata, path }
      }
    }

    test('stops encodes, embeds and streams, starts no queued one and refuses new ones', async () => {
      const children: Array<{ kind: string; aborted: boolean }> = []
      const media = {
        ffmpeg: (args: string[], opts: FfmpegRunOptions = {}) =>
          new Promise<FfmpegResult>((resolve) => {
            const child = { kind: args.includes('-acodec') ? 'encode' : args.includes('-map_metadata') ? 'embed' : 'stream', aborted: false }
            children.push(child)
            opts.onStart?.('ffmpeg')
            opts.signal?.addEventListener('abort', () => {
              child.aborted = true
              opts.onProgress?.({ timemark: '00:00:01', seconds: 1, targetSize: 0 }) // a last line still in the pipe
              resolve({ code: null, killed: true, signal: 'SIGKILL', stderrTail: [] })
            })
          })
      } as unknown as FfmpegRunner
      const { ports, background, calls, solo, book } = await slots(media)
      const session = () => newPlaybackSession(solo, 'user-1', 'html5', {} as never, 0)
      ports.mediaTools.encodeM4b(user, solo, {})
      ports.mediaTools.embedMetadata(user, [book, solo], {})
      await ports.transcode.openStream(session(), 0)
      const resetting = (await ports.transcode.openStream(session(), 0)) as Stream
      await until(() => children.length === 4)
      await resetting.reset(0)
      await until(() => children.length === 5) // the stream is now in the 500 ms pause after a reset

      const before = calls.length
      const startedAt = Date.now()
      const stopped = background.mediaTools.stop()
      ports.mediaTools.encodeM4b(user, book, {}) // HTTP still answers while the background stops
      ports.mediaTools.embedMetadata(user, [solo], {})
      await stopped
      expect(Date.now() - startedAt).toBeLessThan(2000)
      expect(children.map((c) => c.kind).sort()).toEqual(['embed', 'encode', 'stream', 'stream', 'stream'])
      expect(children.every((c) => c.aborted)).toBe(true)
      await expect(ports.transcode.openStream(session(), 0)).rejects.toThrow('Server is stopping')
      const readdir = spyOn(fsPromises, 'readdir') // a loop that is still alive reads its stream's folder, and is silent otherwise
      await Bun.sleep(2700) // the reset pause and one round of the streams' 2 s loop
      const read = readdir.mock.calls.map(([path]) => String(path))
      readdir.mockRestore()
      expect(read).toEqual([])
      expect(children).toHaveLength(5)
      expect(calls.slice(before)).toEqual([])
      expect(logs.info.mock.calls.map((c) => c[1])).not.toContain('[STREAM] Clearing isResetting')
    })

    test('a file move that does not end is given up, so that the shutdown stays under its limit', async () => {
      const { ports, background, solo } = await slots(runner)
      const tools = ports.mediaTools as MediaToolsService
      expect(tools.stopTimeoutMs).toBeLessThan(5000) // the whole shutdown has 10 s, open HTTP requests included
      tools.stopTimeoutMs = 50
      let moving = false
      const spy = spyOn(originalFiles, 'replaceOriginal').mockImplementation(() => ((moving = true), new Promise(() => {})))
      try {
        tools.encodeM4b(user, solo, {})
        await until(() => moving)
        await background.mediaTools.stop()
      } finally {
        spy.mockRestore()
      }
      expect(logs.error.mock.calls.map((c) => c[1])).toContain('[MediaToolsService] A file is still being moved, not waiting any longer')
    })

    test("the streams slot's start removes unfinished backups of a crash", async () => {
      const { background, metadataPath, solo } = await slots(runner)
      const cache = join(metadataPath, 'cache/items', solo.id)
      mkdirSync(cache)
      for (const name of [`${crypto.randomUUID()}.partial`, '01.mp3']) writeFileSync(join(cache, name), '')
      await background.streams.start()
      expect(readdirSync(cache)).toEqual(['01.mp3'])
    })
  })
})
