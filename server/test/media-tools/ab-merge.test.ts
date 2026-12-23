import { describe, expect, setDefaultTimeout, spyOn, test } from 'bun:test'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { loadConfig } from '../../src/config'
import type { AudioFileObject } from '../../src/db/json-types'
import { FfmpegRunner, type FfmpegResult, type FfmpegRunOptions } from '../../src/media/ffmpeg'
import { rawProbe } from '../../src/media/prober'
import { AbMerge } from '../../src/media-tools/ab-merge'
import * as ffmetadata from '../../src/media-tools/ffmetadata'
import { MediaToolsService } from '../../src/media-tools/media-tools-service'
import type { TaskHandle, TaskString } from '../../src/ports'
import type { PortContext } from '../../src/ports/context'
import type { BookExpanded } from '../../src/services/library-items'
import type { AuthedUser } from '../../src/services/tokens'
import { useTempDir } from '../auth/helpers'
import { loadFixtureItem } from '../helpers/fixture-items'
import { recordingPorts } from '../helpers/recording-ports'

setDefaultTimeout(30_000) // the first run of a cold ffmpeg binary can take longer than Bun's 5 s

const TINY_MP3 = join(import.meta.dir, '../fixtures/media/tiny.mp3')
const realRunner = new FfmpegRunner({ config: loadConfig({ FFMPEG_PATH: process.env.FFMPEG_PATH, FFPROBE_PATH: process.env.FFPROBE_PATH }) })

/** A runner whose child only ends when the caller aborts it. */
function hangingRunner() {
  let started!: () => void
  const running = new Promise<void>((resolve) => (started = resolve))
  const runner = {
    ffmpeg: (_args: string[], opts: FfmpegRunOptions = {}) =>
      new Promise<FfmpegResult>((resolve) => {
        opts.signal?.addEventListener('abort', () => {
          opts.onProgress?.({ timemark: '00:00:01', seconds: 1, targetSize: 0 }) // a last line still in the pipe
          resolve({ code: null, killed: true, signal: 'SIGKILL', stderrTail: [] })
        })
        started()
      })
  } as unknown as FfmpegRunner
  return { runner, running }
}

async function until(done: () => boolean): Promise<void> {
  const deadline = Date.now() + 20_000
  while (!done()) {
    if (Date.now() > deadline) throw new Error('condition not met within 20 s')
    await Bun.sleep(5)
  }
}

describe('AbMerge', () => {
  useTempDir()

  /** Book 1 as two copies of tiny.mp3 in a temp folder, and an AbMerge on recording ports. */
  async function setup(runner: FfmpegRunner = realRunner) {
    const { deps, item } = await loadFixtureItem('book-1')
    const libraryItemDir = join(mkdtempSync(join(dirname(deps.config.metadataPath), 'book-')), "It's ü #1")
    mkdirSync(libraryItemDir)
    const media = item.media as BookExpanded
    const files = media.audioFiles!.map((af, i): AudioFileObject => {
      const filename = `0${i + 1}.mp3`
      const path = join(libraryItemDir, filename)
      copyFileSync(TINY_MP3, path)
      return { ...af, index: i + 1, duration: 2, metadata: { ...af.metadata, filename, ext: '.mp3', path, relPath: filename } }
    })
    expect(files).toHaveLength(2)
    media.audioFiles = files
    media.duration = 4
    media.coverPath = null
    media.chapters = [
      { id: 0, start: 0, end: 2, title: 'One; 1' },
      { id: 1, start: 2, end: 4, title: 'Two' }
    ]
    item.path = libraryItemDir
    item.isFile = false
    mkdirSync(join(deps.config.metadataPath, 'cache/items'), { recursive: true })

    const { ports, calls } = recordingPorts()
    const ctx: PortContext = { ...deps, ports: () => ports, deps: () => ({ ...deps, media: runner }) }
    const itemCachePath = join(deps.config.metadataPath, 'cache/items', item.id)
    const finished = () => calls.filter((c) => c.port === 'tasks' && c.method === 'taskFinished').map((c) => (c.args[0] as TaskHandle).toJSON())
    const adminEvents = () => calls.filter((c) => c.port === 'realtime' && c.method === 'adminEmitter').map((c) => c.args as [string, Record<string, unknown>])
    return {
      ctx,
      merge: new AbMerge(ctx),
      item,
      media,
      calls,
      finished,
      adminEvents,
      libraryItemDir,
      itemCachePath,
      target: join(libraryItemDir, "It's ü #1.m4b"),
      temp: join(itemCachePath, "It's ü #1.m4b")
    }
  }

  test('encode merges two tracks into <dir>/<base>.m4b and backs up the originals', async () => {
    const { merge, item, media, finished, libraryItemDir, itemCachePath, target } = await setup()
    chmodSync(join(libraryItemDir, '01.mp3'), 0o640)
    await merge.startAudiobookMerge('user-1', item, {})
    await until(() => finished().length > 0)

    expect(finished()).toMatchObject([{ isFailed: false, error: null }])
    expect(readdirSync(libraryItemDir)).toEqual(["It's ü #1.m4b"])
    expect(statSync(target).mode & 0o777).toBe(0o640) // the first track's permissions
    expect(readdirSync(itemCachePath).sort()).toEqual(['01.mp3', '02.mp3'])
    for (const name of ['01.mp3', '02.mp3']) expect(readFileSync(join(itemCachePath, name)).equals(readFileSync(TINY_MP3))).toBe(true)

    const probed = (await rawProbe(realRunner, target)) as { streams: Array<{ codec_type: string }>; format: { tags: Record<string, string> }; chapters: Array<{ start_time: string; end_time: string; tags: { title: string } }> }
    expect(probed.streams.filter((s) => s.codec_type === 'audio')).toHaveLength(1)
    expect(probed.format.tags.title).toBe(media.title!)
    expect(probed.chapters.map((c) => [Number(c.start_time), Number(c.end_time), c.tags.title])).toEqual([
      [0, 2, 'One; 1'],
      [2, 4, 'Two']
    ])
  })

  test('events in legacy order', async () => {
    const { merge, item, media, calls, finished, adminEvents, libraryItemDir, itemCachePath, target, temp } = await setup()
    await merge.startAudiobookMerge('user-1', item, { bitrate: '64k', other: 'x' })
    await until(() => finished().length > 0)

    const [first] = calls
    expect([first!.port, first!.method]).toEqual(['tasks', 'createAndAddTask'])
    const [action, title, description, showSuccess, data] = first!.args as [string, TaskString, TaskString, boolean, Record<string, unknown>]
    expect([action, title, description, showSuccess]).toEqual(['encode-m4b', { text: 'Encoding M4b', key: 'MessageTaskEncodingM4b' }, { text: `Encoding audiobook "${media.title}" into a single m4b file.`, key: 'MessageTaskEncodingM4bDescription', subs: [media.title!] }, false])
    const inos = media.audioFiles!.map((f) => f.ino)
    const expectedData = {
      libraryItemId: item.id,
      libraryItemDir,
      userId: 'user-1',
      originalTrackPaths: [join(libraryItemDir, '01.mp3'), join(libraryItemDir, '02.mp3')],
      inos,
      tempFilepath: temp,
      targetFilename: "It's ü #1.m4b",
      targetFilepath: target,
      itemCachePath,
      ffmetadataObject: ffmetadata.ffMetadataObject(item, 1),
      chapters: media.chapters,
      coverPath: null,
      ffmetadataPath: join(itemCachePath, 'ffmetadata.txt'),
      duration: 4,
      encodeOptions: { bitrate: '64k', other: 'x' }
    }
    expect(data).toEqual(expectedData)
    expect(Object.keys(data)).toEqual(Object.keys(expectedData))

    const events = adminEvents()
    const tracks = events.filter(([event]) => event === 'track_started' || event === 'track_finished')
    expect(tracks).toEqual([
      ['track_started', { libraryItemId: item.id, ino: inos[0] }],
      ['track_finished', { libraryItemId: item.id, ino: inos[0] }],
      ['track_started', { libraryItemId: item.id, ino: inos[1] }],
      ['track_finished', { libraryItemId: item.id, ino: inos[1] }]
    ])
    expect(events[0]![0]).toBe('track_started')
    const progress = events.filter(([event]) => event.endsWith('_progress'))
    expect(progress.length).toBeGreaterThan(0)
    for (const [event, payload] of progress) expect(Object.keys(payload)).toEqual(event === 'track_progress' ? ['libraryItemId', 'ino', 'progress'] : ['libraryItemId', 'progress'])
    // The embed's progress covers the last 5%.
    const last = events.at(-1)!
    expect(last[0]).toBe('task_progress')
    expect(last[1].progress as number).toBeGreaterThan(95)
    expect(calls.at(-1)).toMatchObject({ port: 'tasks', method: 'taskFinished' })
    expect(finished()).toMatchObject([{ isFailed: false, isFinished: true }])
  })

  test('isEncoding is false until the ffmetadata file is written, then true until the task finishes', async () => {
    const { runner, running } = hangingRunner()
    const { ctx, item, finished, itemCachePath } = await setup(runner)
    const tools = new MediaToolsService(ctx)
    const write = ffmetadata.writeFFMetadataFile
    let whileWriting: boolean | undefined
    const spy = spyOn(ffmetadata, 'writeFFMetadataFile').mockImplementation((...args) => {
      whileWriting = tools.isEncoding(item.id)
      return write(...args)
    })
    try {
      tools.encodeM4b({ id: 'user-1' } as AuthedUser, item, {})
      expect(tools.isEncoding(item.id)).toBe(false)
      await running
    } finally {
      spy.mockRestore()
    }
    expect(whileWriting).toBe(false)
    expect(existsSync(join(itemCachePath, 'ffmetadata.txt'))).toBe(true)
    expect(tools.isEncoding(item.id)).toBe(true)
    expect(tools.isEncoding('another-item')).toBe(false)
    await tools.cancelEncode(item.id)
    expect(tools.isEncoding(item.id)).toBe(false)
    expect(finished()).toHaveLength(1)
    await tools.cancelEncode(item.id) // nothing runs any more
    expect(finished()).toHaveLength(1)
  })

  test('invalid options fail the task without spawning ffmpeg', async () => {
    const { merge, item, finished, libraryItemDir, itemCachePath } = await setup()
    const ffmpeg = spyOn(realRunner, 'ffmpeg')
    try {
      await merge.startAudiobookMerge('user-1', item, { codec: 'aac -y /tmp/x' })
      await until(() => finished().length > 0)
      expect(ffmpeg).not.toHaveBeenCalled()
    } finally {
      ffmpeg.mockRestore()
    }
    expect(finished()).toMatchObject([{ isFailed: true, error: 'Failed to merge audio files', errorKey: 'MessageTaskFailedToMergeAudioFiles', data: { encodeOptions: { codec: 'aac -y /tmp/x' } } }])
    expect(readdirSync(itemCachePath)).toEqual([])
    expect(readdirSync(libraryItemDir).sort()).toEqual(['01.mp3', '02.mp3'])
    expect(merge.pendingTaskFor(item.id)).toBeNull()
  })

  test.skipIf(process.getuid?.() === 0)('unwritable target dir fails with Target directory is not writable', async () => {
    const { merge, item, finished, libraryItemDir } = await setup()
    chmodSync(libraryItemDir, 0o555)
    try {
      await merge.startAudiobookMerge('user-1', item, {})
      await until(() => finished().length > 0)
    } finally {
      chmodSync(libraryItemDir, 0o755)
    }
    expect(finished()).toMatchObject([{ isFailed: true, error: 'Target directory is not writable', errorKey: 'MessageTaskTargetDirectoryNotWritable' }])
  })

  test('an item cache folder that cannot be made fails the task', async () => {
    const { merge, item, finished, itemCachePath } = await setup()
    copyFileSync(TINY_MP3, itemCachePath) // a file where the folder should be
    await merge.startAudiobookMerge('user-1', item, {})
    await until(() => finished().length > 0)
    expect(finished()).toMatchObject([{ isFailed: true, error: 'Failed to write metadata file', errorKey: 'MessageTaskFailedToWriteMetadataFile' }])
  })

  test('cancelEncode aborts ffmpeg, fails with Task canceled by user, removes temp files, then taskFinished', async () => {
    const { runner, running } = hangingRunner()
    const { merge, item, calls, finished, libraryItemDir, itemCachePath, temp } = await setup(runner)
    await merge.startAudiobookMerge('user-1', item, {})
    await running
    copyFileSync(TINY_MP3, temp) // what a real ffmpeg has written so far
    let leftAtFinish: string[] | undefined
    const taskFinished = merge['ctx'].ports().tasks.taskFinished
    merge['ctx'].ports().tasks.taskFinished = (task) => {
      leftAtFinish = readdirSync(itemCachePath)
      taskFinished(task)
    }
    await merge.cancelEncode(merge.pendingTaskFor(item.id)!)
    expect(leftAtFinish).toEqual([])
    expect(finished()).toMatchObject([{ isFailed: true, error: 'Task canceled by user', errorKey: 'MessageTaskCanceledByUser' }])
    expect(Object.keys(finished()[0]!.data)).not.toContain('ffmpeg')
    expect(calls.at(-1)).toMatchObject({ port: 'tasks', method: 'taskFinished' })
    expect(readdirSync(libraryItemDir).sort()).toEqual(['01.mp3', '02.mp3'])
  })

  test('a cancel that lands once the embed is done leaves the originals alone', async () => {
    const { merge, item, finished, libraryItemDir, itemCachePath } = await setup()
    const realFfmpeg = realRunner.ffmpeg.bind(realRunner)
    let cancelled: Promise<void> | undefined
    const spy = spyOn(realRunner, 'ffmpeg').mockImplementation(async (args, opts) => {
      const result = await realFfmpeg(args, opts)
      if (args.includes('-map_metadata')) cancelled = merge.cancelEncode(merge.pendingTaskFor(item.id)!) // ffmpeg has exited, its output is not moved yet
      return result
    })
    try {
      await merge.startAudiobookMerge('user-1', item, {})
      await until(() => finished().length > 0)
      await cancelled
      await Bun.sleep(50) // the run itself ends after the cancel
    } finally {
      spy.mockRestore()
    }
    expect(finished()).toMatchObject([{ isFailed: true, error: 'Task canceled by user' }])
    expect(readdirSync(itemCachePath)).toEqual([])
    expect(readdirSync(libraryItemDir).sort()).toEqual(['01.mp3', '02.mp3'])
    expect(readFileSync(join(libraryItemDir, '01.mp3')).equals(readFileSync(TINY_MP3))).toBe(true)
  })

  test('stop aborts a running merge, resolves within 2 s, emits nothing after', async () => {
    const { runner, running } = hangingRunner()
    const { merge, item, calls, itemCachePath } = await setup(runner)
    await merge.startAudiobookMerge('user-1', item, {})
    await running
    const before = calls.length
    const startedAt = Date.now()
    await merge.stop()
    expect(Date.now() - startedAt).toBeLessThan(2000)
    await Bun.sleep(50)
    expect(calls.slice(before)).toEqual([])
    expect(readdirSync(itemCachePath)).toContain('ffmetadata.txt') // stop removes no output
  })

  test('stop while the encode is being set up: no ffmpeg run, nothing emitted', async () => {
    const { merge, item, calls } = await setup()
    const ffmpeg = spyOn(realRunner, 'ffmpeg')
    try {
      await merge.startAudiobookMerge('user-1', item, {})
      const before = calls.length
      await merge.stop()
      await Bun.sleep(100)
      expect(ffmpeg).not.toHaveBeenCalled()
      expect(calls.slice(before)).toEqual([])
    } finally {
      ffmpeg.mockRestore()
    }
  })
})
