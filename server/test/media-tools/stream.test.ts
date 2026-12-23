import { describe, expect, setDefaultTimeout, spyOn, test } from 'bun:test'
import { chmodSync, copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import * as fsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { loadConfig } from '../../src/config'
import type { AudioFileObject } from '../../src/db/json-types'
import { FfmpegRunner, type FfmpegResult, type FfmpegRunOptions } from '../../src/media/ffmpeg'
import { Stream } from '../../src/media-tools/stream'
import type { PortContext } from '../../src/ports/context'
import type { BookExpanded } from '../../src/services/library-items'
import { newPlaybackSession } from '../../src/services/playback/sessions'
import { logs, useTempDir } from '../auth/helpers'
import { asJson, loadFixtureItem } from '../helpers/fixture-items'
import { recordingPorts } from '../helpers/recording-ports'
import { until } from '../helpers/until'

setDefaultTimeout(30_000) // the first run of a cold ffmpeg binary can take longer than Bun's 5 s

const TINY_MP3 = join(import.meta.dir, '../fixtures/media/tiny.mp3')
const realRunner = () => new FfmpegRunner({ config: loadConfig({ FFMPEG_PATH: process.env.FFMPEG_PATH, FFPROBE_PATH: process.env.FFPROBE_PATH }) })

type Exit = Partial<FfmpegResult> & { stderr?: string[] }

/** A runner whose children run until the test ends them (`exit`) or the caller aborts them. */
function fakeRunner(onSpawn: (child: { args: string[]; exit(result: Exit): void }, index: number) => void = () => {}) {
  const children: Array<{ args: string[]; exit(result: Exit): void; live: boolean }> = []
  let maxLive = 0
  const runner = {
    ffmpeg: (args: string[], opts: FfmpegRunOptions = {}) =>
      new Promise<FfmpegResult>((resolve) => {
        const child = {
          args,
          live: true,
          exit({ stderr = [], ...result }: Exit) {
            if (!child.live) return
            child.live = false
            for (const line of stderr) opts.onStderrLine?.(line)
            resolve({ code: 0, killed: false, signal: null, stderrTail: [], ...result })
          }
        }
        // A killed process needs a moment to exit.
        opts.signal?.addEventListener('abort', () => setTimeout(() => child.exit({ code: null, killed: true, signal: 'SIGKILL' }), 20))
        children.push(child)
        maxLive = Math.max(maxLive, children.filter((c) => c.live).length)
        opts.onStart?.('ffmpeg ' + args.join(' '))
        onSpawn(child, children.length - 1)
      })
  } as unknown as FfmpegRunner
  return { runner, children, live: () => children.filter((c) => c.live).length, maxLive: () => maxLive }
}

describe('Stream', () => {
  useTempDir()

  async function setup(runner: FfmpegRunner, { startTime = 0, duration = 2, ext = '.mp3' } = {}) {
    const { deps, item } = await loadFixtureItem('book-solo')
    const media = item.media as BookExpanded
    const path = join(mkdtempSync(join(dirname(deps.config.metadataPath), 'book-')), `-it's ü #1${ext}`)
    copyFileSync(TINY_MP3, path)
    const template = media.audioFiles![0]!
    media.audioFiles = [{ ...template, index: 1, duration, codec: 'mp3', mimeType: 'audio/mpeg', metadata: { ...template.metadata, path, ext } } as AudioFileObject]
    media.duration = duration
    const { ports, calls } = recordingPorts()
    const ctx: PortContext = { ...deps, ports: () => ports, deps: () => ({ ...deps, media: runner }) }
    const session = newPlaybackSession(item, 'u1', 'html5', {} as never, startTime)
    const streamsPath = join(deps.config.metadataPath, 'streams')
    const stream = new Stream(ctx, session, item, streamsPath, startTime)
    let closed = 0
    stream.onClosed = () => closed++
    await stream.generatePlaylist()
    const events = () => calls.filter((c) => c.port === 'realtime').map((c) => [c.method, ...c.args] as [string, string, string, any])
    return { stream, session, item, events, names: () => events().map((e) => e[2]), errors: () => events().filter((e) => e[2] === 'stream_error').map((e) => e[3]), dir: join(streamsPath, session.id), closed: () => closed }
  }

  const running = async (options?: Parameters<typeof setup>[1]) => {
    const fake = fakeRunner()
    const s = await setup(fake.runner, options)
    void s.stream.start()
    await until(() => fake.live() === 1)
    return { ...s, fake }
  }

  test('start emits stream_progress 0% when ffmpeg starts, writes output-0.ts, then emits stream_open with toJSON', async () => {
    const { stream, session, item, events, dir } = await setup(realRunner())
    expect(readFileSync(join(dir, 'output.m3u8'), 'utf8')).toContain('#EXTINF:2,\noutput-0.ts\n#EXT-X-ENDLIST')
    await stream.start()

    expect(readdirSync(dir).sort()).toEqual(['files.txt', 'final-output.m3u8', 'output-0.ts', 'output.m3u8'])
    expect(events()).toEqual([
      ['clientEmitter', 'u1', 'stream_progress', { stream: session.id, chunks: [], numSegments: 0, percent: '0%' }],
      ['clientEmitter', 'u1', 'stream_open', { ...stream.toJSON(), isTranscodeComplete: false }]
    ])
    const json = asJson(events()[1]![3])
    expect(Object.keys(json)).toEqual(['id', 'userId', 'libraryItem', 'episode', 'segmentLength', 'playlistPath', 'clientPlaylistUri', 'startTime', 'segmentStartNumber', 'isTranscodeComplete'])
    expect(json).toMatchObject({ id: session.id, userId: 'u1', libraryItem: { id: item.id }, episode: null, segmentLength: 6, playlistPath: join(dir, 'output.m3u8'), clientPlaylistUri: `/hls/${session.id}/output.m3u8`, startTime: 0, segmentStartNumber: 0, isTranscodeComplete: false })
    expect(stream.toJSON().isTranscodeComplete).toBe(true)
    await stream.close()
  })

  // Legacy clears the loop when ffmpeg ends, so only a loop that starts later (after a reset) gets to send it.
  test('stream_ready is sent when ffmpeg ended before the loop of a reset started', async () => {
    const { stream, names } = await setup(realRunner())
    await stream.start()
    await stream.reset(0)
    expect(stream.isResetting).toBe(true)
    await until(() => names().includes('stream_ready'))
    expect(names()).toEqual(['stream_progress', 'stream_open', 'stream_progress', 'stream_ready'])
    expect(stream.isResetting).toBe(false)
    await stream.close()
  })

  test('the 2 s check reports the segments on disk, and stream_open once there are more than 6', async () => {
    const { stream, events, dir } = await running({ duration: 100 })
    for (const n of [0, 1, 2, 4, 6, 7, 8]) writeFileSync(join(dir, `output-${n}.ts`), '')
    await until(() => events().length === 3)
    expect(events()[1]!.slice(2)).toEqual(['stream_open', stream.toJSON()])
    expect(events()[2]!.slice(2)).toEqual(['stream_progress', { stream: stream.id, percent: '41.18%', chunks: ['0-2', 4, '6-8'], numSegments: 17 }])
    await stream.close()
  })

  describe('checkSegmentNumberRequest', () => {
    test('before the first segment: resets 30 s before the segment and answers its time', async () => {
      const { stream, fake } = await running({ startTime: 600, duration: 1200 })
      expect(stream.toJSON().segmentStartNumber).toBe(95)
      expect(await stream.checkSegmentNumberRequest(95)).toBeNull()
      expect(await stream.checkSegmentNumberRequest(50)).toBe(300)
      expect(stream.toJSON().startTime).toBe(270)
      await until(() => fake.children.length === 2)
      expect(fake.live()).toBe(1)
      await stream.close()
    })

    test('more than 10 segments past the furthest one: the same', async () => {
      const { stream, dir, names } = await running({ duration: 1200 })
      expect(await stream.checkSegmentNumberRequest(150)).toBeNull() // nothing created yet
      writeFileSync(join(dir, 'output-3.ts'), '')
      await until(() => names().length === 2)
      expect(await stream.checkSegmentNumberRequest(13)).toBeNull()
      expect(await stream.checkSegmentNumberRequest(Number.NaN)).toBeNull()
      expect(await stream.checkSegmentNumberRequest(14)).toBe(84)
      expect(stream.toJSON().startTime).toBe(54)
      await stream.close()
    })

    test('after the transcode is complete: null', async () => {
      const { stream, fake } = await running({ duration: 1200 })
      fake.children[0]!.exit({})
      await until(() => stream.toJSON().isTranscodeComplete === true)
      expect(await stream.checkSegmentNumberRequest(199)).toBeNull()
      await stream.close()
    })
  })

  test('two resets that race: the second is refused, and the old child is gone before the new one starts', async () => {
    const { stream, fake } = await running({ duration: 1200 })
    await Promise.all([stream.reset(100), stream.reset(500)])
    expect(logs.info.mock.calls.map((c) => c[1])).toContain(`[STREAM] Stream ${stream.id} already resetting`)
    expect(stream.toJSON().startTime).toBe(100)
    await until(() => fake.children.length === 2)
    expect([fake.live(), fake.maxLive()]).toEqual([1, 1])
    await until(() => !stream.isResetting)
    await stream.reset(500)
    await until(() => fake.children.length === 3)
    expect([fake.live(), fake.maxLive()]).toEqual([1, 1])
    await stream.close()
  })

  describe('ffmpeg fails', () => {
    const failed = { code: 1, stderr: ['Error while decoding'] }
    const codec = (args: string[]) => args[args.indexOf('-c:a') + 1]

    test('a copy of an m4b that exits with code 1 is tried once more with aac', async () => {
      const fake = fakeRunner((child) => child.exit(failed))
      const { stream, errors, dir, closed } = await setup(fake.runner, { ext: '.m4b' })
      void stream.start()
      await until(() => errors().length > 0)
      expect(fake.children.map((c) => codec(c.args))).toEqual(['copy', 'aac'])
      expect(errors()).toEqual([{ id: stream.id, error: 'ffmpeg exited with code 1: Error while decoding' }])
      expect([existsSync(dir), closed()]).toEqual([false, 1])
    })

    test('the retry also runs when the copy fails right after a reset', async () => {
      const fake = fakeRunner((child, index) => index === 1 && child.exit(failed))
      const { stream } = await setup(fake.runner, { ext: '.m4b', duration: 1200 })
      void stream.start()
      await until(() => fake.children.length === 1)
      await stream.reset(60)
      await until(() => fake.children.length === 3)
      expect(codec(fake.children[2]!.args)).toBe('aac')
      await until(() => !stream.isResetting)
      expect(fake.live()).toBe(1)
      await stream.close()
    })

    test.each<[string, string, Exit, string]>([
      ['No such file or directory', '.m4b', { code: 1, stderr: ['/b/x.m4b: No such file or directory '] }, 'ffmpeg exited with code 1: /b/x.m4b: No such file or directory'],
      ['a track that is not an mp4', '.mp3', failed, 'ffmpeg exited with code 1: Error while decoding'],
      ['a child killed by someone else', '.m4b', { code: null, signal: 'SIGKILL' }, 'ffmpeg was killed with signal SIGKILL'],
      ['a full disk reported with exit code 0', '.mp3', { code: 0, stderr: ['av_interleaved_write_frame(): No space left on device'] }, 'av_interleaved_write_frame(): No space left on device'],
      ['a full disk reported with exit code 228', '.m4b', { code: 228, stderr: ['Error writing trailer: No space left on device'] }, 'ffmpeg exited with code 228: Error writing trailer: No space left on device']
    ])('%s closes the stream with stream_error', async (_label, ext, exit, error) => {
      const fake = fakeRunner((child) => child.exit(exit))
      const { stream, names, errors, dir, closed } = await setup(fake.runner, { ext })
      await stream.start()
      expect(errors()).toEqual([{ id: stream.id, error }])
      expect(names()).toEqual(['stream_progress', 'stream_error'])
      expect([fake.children.length, existsSync(dir), closed()]).toEqual([1, false, 1])
    })

    test('ffmpeg cannot be started', async () => {
      const { stream, errors, closed } = await setup(new FfmpegRunner({ config: loadConfig({ FFMPEG_PATH: '/no/such/ffmpeg' }) }))
      await stream.start()
      expect(errors()).toHaveLength(1)
      expect(closed()).toBe(1)
    })

    test('the concat list cannot be written (the folder is gone)', async () => {
      const fake = fakeRunner()
      const { stream, errors, dir } = await setup(fake.runner)
      rmSync(dir, { recursive: true })
      await stream.start()
      expect(errors()).toEqual([{ id: stream.id, error: 'Failed to write stream concat file' }])
      expect(fake.children).toHaveLength(0)
    })
  })

  test('the stream folder vanishes during the transcode: the child is killed and the stream closes with stream_error', async () => {
    const { stream, errors, names, dir, closed, fake } = await running({ duration: 1200 })
    rmSync(dir, { recursive: true })
    await until(() => errors().length > 0)
    expect(errors()).toEqual([{ id: stream.id, error: 'Failed to read stream folder' }])
    expect([names(), fake.live(), closed()]).toEqual([['stream_progress', 'stream_error'], 0, 1])
  })

  describe('close', () => {
    test('waits for the child, removes the folder, emits stream_closed with the id and calls onClosed; a second call does nothing more', async () => {
      const { stream, events, dir, closed, fake } = await running()
      await Promise.all([stream.close(), stream.close('late')])
      await stream.close()
      expect(events().slice(1)).toEqual([['clientEmitter', 'u1', 'stream_closed', stream.id]])
      expect([existsSync(dir), closed(), fake.live()]).toEqual([false, 1, 0])
    })

    test('with a message emits stream_error instead', async () => {
      const { stream, events } = await running()
      await stream.close(' broken \n')
      expect(events().slice(1)).toEqual([['clientEmitter', 'u1', 'stream_error', { id: stream.id, error: 'broken' }]])
    })

    test('a folder that cannot be removed is logged; the stream still closes', async () => {
      const { stream, names, dir, closed } = await running()
      const rm = fsPromises.rm
      const spy = spyOn(fsPromises, 'rm').mockImplementation((path, options) => (path === dir ? Promise.reject(new Error('EBUSY')) : rm(path, options)))
      try {
        await stream.close()
      } finally {
        spy.mockRestore()
      }
      expect([names().at(-1), closed()]).toEqual(['stream_closed', 1])
    })

    test('during start (the concat list is being written): ffmpeg never runs', async () => {
      const fake = fakeRunner()
      const { stream, names } = await setup(fake.runner)
      const started = stream.start()
      await stream.close()
      await started
      expect([fake.children.length, names()]).toEqual([0, ['stream_closed']])
    })

    test('while a reset waits for the old child: no new one starts', async () => {
      const { stream, names, fake } = await running({ duration: 1200 })
      const reset = stream.reset(300)
      await stream.close()
      await reset
      await Bun.sleep(100) // a start would have spawned by now
      expect([fake.children.length, names()]).toEqual([1, ['stream_progress', 'stream_closed']])
    })

    test('in the 500 ms pause after a reset: the loop does not start', async () => {
      const { stream, names, fake } = await running({ duration: 1200 })
      await stream.reset(300)
      await until(() => fake.children.length === 2)
      await stream.close()
      await Bun.sleep(700)
      expect([fake.live(), names()]).toEqual([0, ['stream_progress', 'stream_closed']])
    })

    test('start and reset of a closed stream do nothing', async () => {
      const { stream, fake, names } = await running()
      await stream.close()
      await stream.start()
      await stream.reset(1)
      expect([fake.children.length, names().length]).toEqual([1, 2])
    })
  })

  test('stop in the 500 ms pause after a reset clears the pause: no loop starts', async () => {
    const { stream, fake } = await running({ duration: 1200 })
    await stream.reset(300)
    await until(() => fake.children.length === 2)
    await stream.stop()
    await Bun.sleep(700)
    expect(fake.live()).toBe(0)
    expect(logs.info.mock.calls.map((c) => c[1])).not.toContain('[STREAM] Clearing isResetting')
  })

  test('a child that does not exit is logged, and stop still ends', async () => {
    let spawned = false
    const { stream } = await setup({ ffmpeg: () => ((spawned = true), new Promise(() => {})) } as unknown as FfmpegRunner)
    void stream.start()
    await until(() => spawned)
    await stream.stop()
    expect(logs.error.mock.calls.map((c) => c[1])).toEqual(['[STREAM] Transcode never closed...'])
  })

  test('stop kills the real child, emits nothing, clears the timers and keeps the folder', async () => {
    const script = join(mkdtempSync(join(tmpdir(), 'abs-hang-')), 'ffmpeg.sh')
    writeFileSync(script, '#!/bin/sh\ntrap "" TERM INT\nwhile :; do :; done\n')
    chmodSync(script, 0o755)
    const runner = new FfmpegRunner({ config: loadConfig({ FFMPEG_PATH: script }) })
    const { stream, names, dir, closed } = await setup(runner)
    const ended = stream.start()
    await until(() => names().length === 1)
    const before = Date.now()
    await stream.stop()
    await ended
    expect(Date.now() - before).toBeLessThan(2000)
    await stream.close('after stop')
    const readdir = spyOn(fsPromises, 'readdir') // a loop that is still alive reads the folder, and is silent otherwise
    await Bun.sleep(2200) // one round of the 2 s loop
    const read = readdir.mock.calls.map(([path]) => String(path))
    readdir.mockRestore()
    expect(read).toEqual([])
    expect([names(), existsSync(dir), closed()]).toEqual([['stream_progress'], true, 0])
    rmSync(dirname(script), { recursive: true })
  })
})
