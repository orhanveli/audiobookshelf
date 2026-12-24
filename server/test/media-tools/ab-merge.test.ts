import { describe, expect, setDefaultTimeout, spyOn, test } from 'bun:test'
import * as fsPromises from 'node:fs/promises'
import { appendFileSync, chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, extname, join } from 'node:path'
import { loadConfig } from '../../src/config'
import type { AudioFileObject } from '../../src/db/json-types'
import { FfmpegRunner, type FfmpegResult, type FfmpegRunOptions } from '../../src/media/ffmpeg'
import { rawProbe } from '../../src/media/prober'
import { AbMerge } from '../../src/media-tools/ab-merge'
import * as ffmetadata from '../../src/media-tools/ffmetadata'
import { MediaToolsService } from '../../src/media-tools/media-tools-service'
import * as originalFiles from '../../src/media-tools/original-files'
import type { TaskHandle, TaskString } from '../../src/ports'
import type { PortContext } from '../../src/ports/context'
import type { BookExpanded } from '../../src/services/library-items'
import type { AuthedUser } from '../../src/services/tokens'
import { useTempDir } from '../auth/helpers'
import { loadFixtureItem } from '../helpers/fixture-items'
import { recordingPorts } from '../helpers/recording-ports'
import { until } from '../helpers/until'

setDefaultTimeout(30_000) // the first run of a cold ffmpeg binary can take longer than Bun's 5 s

const TINY_MP3 = join(import.meta.dir, '../fixtures/media/tiny.mp3')
const TINY_M4B = join(import.meta.dir, '../fixtures/media/tiny-chapters.m4b')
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

/** Which track of `setup` the file is (its last byte). */
const trackIn = (path: string) => Number(readFileSync(path).toString('latin1').at(-1))

const durationOf = async (path: string) => Number(((await rawProbe(realRunner, path)) as { format: { duration: string } }).format.duration)

describe('AbMerge', () => {
  useTempDir()

  /** Book 1 as copies of tiny.mp3 in a temp folder (`names`: paths in it), and an AbMerge on recording ports. */
  async function setup(runner: FfmpegRunner = realRunner, names = ['01.mp3', '02.mp3']) {
    const { deps, item } = await loadFixtureItem('book-1')
    const libraryItemDir = join(mkdtempSync(join(dirname(deps.config.metadataPath), 'book-')), "It's ü #1")
    mkdirSync(libraryItemDir)
    const media = item.media as BookExpanded
    const template = media.audioFiles![0]!
    const files = names.map((relPath, i): AudioFileObject => {
      const path = join(libraryItemDir, relPath)
      mkdirSync(dirname(path), { recursive: true })
      copyFileSync(TINY_MP3, path)
      appendFileSync(path, `track ${i}`) // tells the backups apart; ffmpeg skips it
      return { ...template, ino: `ino-${i}`, index: i + 1, duration: 2, metadata: { ...template.metadata, filename: basename(path), ext: extname(path), path, relPath } }
    })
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
    expect(['01.mp3', '02.mp3'].map((name) => trackIn(join(itemCachePath, name)))).toEqual([0, 1])

    const probed = (await rawProbe(realRunner, target)) as { streams: Array<{ codec_type: string }>; format: { tags: Record<string, string> }; chapters: Array<{ start_time: string; end_time: string; tags: { title: string } }> }
    expect(probed.streams.filter((s) => s.codec_type === 'audio')).toHaveLength(1)
    expect(probed.format.tags.title).toBe(media.title!)
    expect(probed.chapters.map((c) => [Number(c.start_time), Number(c.end_time), c.tags.title])).toEqual([
      [0, 2, 'One; 1'],
      [2, 4, 'Two']
    ])
  })

  // Upstream #4505
  test('a book with more than 255 chapters gets no Nero chapter list', async () => {
    const { merge, item, media, finished, target } = await setup()
    media.chapters = Array.from({ length: 256 }, (_, id) => ({ id, start: id / 100, end: (id + 1) / 100, title: `C${id}` }))
    await merge.startAudiobookMerge('user-1', item, {})
    await until(() => finished().length > 0)
    expect(((await rawProbe(realRunner, target)) as { chapters: unknown[] }).chapters).toHaveLength(256)
    expect(readFileSync(target).includes('chpl')).toBe(false)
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

  test.each([
    ['before the merge has spawned', '-acodec', 'before'],
    ['once the merge has exited', '-acodec', 'after'],
    ['once the embed has exited', '-map_metadata', 'after']
  ])('a cancel that lands %s leaves the originals alone', async (_label, arg, when) => {
    const { merge, item, finished, libraryItemDir, itemCachePath } = await setup()
    const realFfmpeg = realRunner.ffmpeg.bind(realRunner)
    let cancelled: Promise<void> | undefined
    const spy = spyOn(realRunner, 'ffmpeg').mockImplementation(async (args, opts) => {
      const cancel = () => (cancelled = merge.cancelEncode(merge.pendingTaskFor(item.id)!))
      if (args.includes(arg) && when === 'before') void cancel()
      const result = await realFfmpeg(args, opts)
      if (args.includes(arg) && when === 'after') void cancel()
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
    expect(trackIn(join(libraryItemDir, '01.mp3'))).toBe(0)
  })

  test('a cancel while the metadata is being embedded leaves no temp file in the item cache', async () => {
    const { merge, item, finished, libraryItemDir, itemCachePath } = await setup()
    const realFfmpeg = realRunner.ffmpeg.bind(realRunner)
    const { runner, running } = hangingRunner()
    const spy = spyOn(realRunner, 'ffmpeg').mockImplementation((args, opts) => {
      if (!args.includes('-map_metadata')) return realFfmpeg(args, opts)
      writeFileSync(args.at(-1)!, 'half')
      return runner.ffmpeg(args, opts)
    })
    try {
      await merge.startAudiobookMerge('user-1', item, {})
      await running
      await merge.cancelEncode(merge.pendingTaskFor(item.id)!)
    } finally {
      spy.mockRestore()
    }
    expect(finished()).toMatchObject([{ isFailed: true, error: 'Task canceled by user' }])
    expect(readdirSync(itemCachePath)).toEqual([])
    expect(readdirSync(libraryItemDir).sort()).toEqual(['01.mp3', '02.mp3'])
  })

  test('a cancel while the files are being moved is ignored: the task finishes, isEncoding stays true until then', async () => {
    const { ctx, item, calls, finished, libraryItemDir, itemCachePath, target } = await setup()
    const tools = new MediaToolsService(ctx)
    const replace = originalFiles.replaceOriginal
    let duringMove: { before: boolean; after: boolean; finished: number } | undefined
    const spy = spyOn(originalFiles, 'replaceOriginal').mockImplementation(async (src, dest) => {
      if (dest === join(libraryItemDir, '01.mp3')) {
        const before = tools.isEncoding(item.id)
        await tools.cancelEncode(item.id)
        duringMove = { before, after: tools.isEncoding(item.id), finished: finished().length }
      }
      return replace(src, dest)
    })
    try {
      tools.encodeM4b({ id: 'user-1' } as AuthedUser, item, {})
      await until(() => finished().length > 0)
    } finally {
      spy.mockRestore()
    }
    expect(duringMove).toEqual({ before: true, after: true, finished: 0 })
    expect(finished()).toMatchObject([{ isFailed: false, error: null }])
    expect(calls.at(-1)).toMatchObject({ port: 'tasks', method: 'taskFinished' })
    expect(tools.isEncoding(item.id)).toBe(false)
    expect(readdirSync(libraryItemDir)).toEqual([basename(target)])
    expect(statSync(target).size).toBeGreaterThan(0)
    expect(readdirSync(itemCachePath).sort()).toEqual(['01.mp3', '02.mp3'])
  })

  test('tracks with the same file name get distinct backups, clear of every other name in use', async () => {
    const { merge, item, finished, itemCachePath } = await setup(realRunner, ['CD1/01.mp3', 'CD2/01.mp3', 'CD3/01 (2).mp3', 'CD4/01.mp3'])
    mkdirSync(itemCachePath)
    for (const name of ['01.mp3', '01 (3).mp3']) writeFileSync(join(itemCachePath, name), 'older backup')
    await merge.startAudiobookMerge('user-1', item, {})
    await until(() => finished().length > 0)
    expect(finished()).toMatchObject([{ isFailed: false }])
    expect(['01 (2).mp3', '01 (4).mp3', '01 (2) (2).mp3', '01 (5).mp3'].map((name) => trackIn(join(itemCachePath, name)))).toEqual([0, 1, 2, 3])
    expect(['01.mp3', '01 (3).mp3'].map((name) => readFileSync(join(itemCachePath, name), 'utf8'))).toEqual(['older backup', 'older backup'])
    expect(readdirSync(itemCachePath)).toHaveLength(6)
  })

  test.each(['with hard links', 'on a mount without hard links'])('files that take the names during the first copy (an embed of the same book) are not replaced, %s', async (mount) => {
    const { merge, item, finished, itemCachePath } = await setup(realRunner, ['CD1/01.mp3', 'CD2/01.mp3', '02.mp3'])
    const copyFile = fsPromises.copyFile
    const embedBackups = ['01.mp3', '01 (2).mp3', '02.mp3']
    const spies = [
      spyOn(fsPromises, 'copyFile').mockImplementation(async (src, dest) => {
        await copyFile(src, dest)
        for (const name of embedBackups) writeFileSync(join(itemCachePath, name), 'kept')
      }),
      ...(mount === 'with hard links' ? [] : [spyOn(fsPromises, 'link').mockRejectedValue(Object.assign(new Error('EPERM'), { code: 'EPERM' }))])
    ]
    try {
      await merge.startAudiobookMerge('user-1', item, {})
      await until(() => finished().length > 0)
    } finally {
      for (const spy of spies) spy.mockRestore()
    }
    expect(finished()).toMatchObject([{ isFailed: false }])
    expect(embedBackups.map((name) => readFileSync(join(itemCachePath, name), 'utf8'))).toEqual(['kept', 'kept', 'kept'])
    expect(['01 (3).mp3', '01 (4).mp3', '02 (2).mp3'].map((name) => trackIn(join(itemCachePath, name)))).toEqual([0, 1, 2])
    expect(readdirSync(itemCachePath)).toHaveLength(6)
  })

  test('tracks named like the output: backed up as <base>.backup.m4b, without hitting a track of that name', async () => {
    const { merge, item, finished, itemCachePath, libraryItemDir, target } = await setup(realRunner, ["It's ü #1.m4b", "CD2/It's ü #1.m4b", "CD3/It's ü #1.backup.m4b"])
    await merge.startAudiobookMerge('user-1', item, {})
    await until(() => finished().length > 0)
    expect(finished()).toMatchObject([{ isFailed: false }])
    expect(["It's ü #1.backup.m4b", "It's ü #1.backup (2).m4b", "It's ü #1.backup (3).m4b"].map((name) => trackIn(join(itemCachePath, name)))).toEqual([0, 1, 2])
    expect(readdirSync(itemCachePath)).toHaveLength(3)
    expect(readdirSync(libraryItemDir).filter((name) => name.endsWith('.m4b'))).toEqual([basename(target)])
    expect(await durationOf(target)).toBeCloseTo(6, 0)
  })

  test('re-encoding a single m4b file (item.isFile) backs the original up and replaces it', async () => {
    const { merge, item, media, finished, itemCachePath, libraryItemDir } = await setup(realRunner, ['01.mp3'])
    const book = join(libraryItemDir, 'Solo.m4b')
    renameSync(join(libraryItemDir, '01.mp3'), join(libraryItemDir, 'other.mp3')) // another item's file in the same folder
    copyFileSync(TINY_M4B, book)
    Object.assign(media.audioFiles![0]!.metadata, { filename: 'Solo.m4b', ext: '.m4b', path: book, relPath: 'Solo.m4b' })
    item.isFile = true
    item.path = book
    await merge.startAudiobookMerge('user-1', item, { bitrate: '32k' })
    await until(() => finished().length > 0)
    expect(finished()).toMatchObject([{ isFailed: false, data: { libraryItemDir, targetFilename: 'Solo.m4b', targetFilepath: book } }])
    expect(readdirSync(itemCachePath)).toEqual(['Solo.backup.m4b'])
    expect(readFileSync(join(itemCachePath, 'Solo.backup.m4b')).equals(readFileSync(TINY_M4B))).toBe(true)
    expect(readFileSync(book).equals(readFileSync(TINY_M4B))).toBe(false)
    expect(await durationOf(book)).toBeGreaterThan(0)
    expect(readdirSync(libraryItemDir).sort()).toEqual(['Solo.m4b', 'other.mp3'])
  })

  /** Runs `encode` while `file` can be neither copied, linked nor renamed. */
  async function whileBackupFails(file: string, encode: () => Promise<void>) {
    const refuse = (method: 'copyFile' | 'link' | 'rename') => {
      const original = fsPromises[method] as (from: string, to: string) => Promise<void>
      return spyOn(fsPromises, method).mockImplementation((async (from: string, to: string) => {
        if (from === file) throw Object.assign(new Error('EACCES'), { code: 'EACCES' })
        return original(from, to)
      }) as never)
    }
    const spies = [refuse('copyFile'), refuse('link'), refuse('rename')]
    try {
      await encode()
    } finally {
      for (const spy of spies) spy.mockRestore()
    }
  }

  test("the first track's backup fails: the task fails and every library file stays", async () => {
    const { merge, item, finished, itemCachePath, libraryItemDir, temp } = await setup()
    await whileBackupFails(join(libraryItemDir, '01.mp3'), async () => {
      await merge.startAudiobookMerge('user-1', item, {})
      await until(() => finished().length > 0)
    })
    expect(finished()).toMatchObject([{ isFailed: true, error: 'Failed to backup audio file "01.mp3"', errorKey: 'MessageTaskFailedToBackupAudioFile', errorSubs: ['01.mp3'] }])
    expect(readdirSync(libraryItemDir).sort()).toEqual(['01.mp3', '02.mp3'])
    expect(['01.mp3', '02.mp3'].map((name) => trackIn(join(libraryItemDir, name)))).toEqual([0, 1])
    expect(existsSync(temp)).toBe(false)
  })

  test('the m4b would replace a later track whose backup fails: the task fails and every library file stays', async () => {
    const names = ['01.mp3', '02.mp3', "It's ü #1.m4b"]
    const { merge, item, finished, itemCachePath, libraryItemDir } = await setup(realRunner, names)
    await whileBackupFails(join(libraryItemDir, "It's ü #1.m4b"), async () => {
      await merge.startAudiobookMerge('user-1', item, {})
      await until(() => finished().length > 0)
    })
    expect(finished()).toMatchObject([{ isFailed: true, errorKey: 'MessageTaskFailedToBackupAudioFile', errorSubs: ["It's ü #1.m4b"] }])
    expect(readdirSync(libraryItemDir).sort()).toEqual(names)
    expect(names.map((name) => trackIn(join(libraryItemDir, name)))).toEqual([0, 1, 2])
  })

  // The embed's backup of a book `<base>.m4b` has the name the encode wants for its merged file.
  describe('after an embed with backup, the untouched original stays', () => {
    async function embedded() {
      const context = await setup(realRunner, ["It's ü #1.m4b"])
      const { ctx, item, finished, itemCachePath, target } = context
      copyFileSync(TINY_M4B, target)
      const file = item.media as BookExpanded
      Object.assign(file.audioFiles![0]!, { mimeType: 'audio/mp4' })
      const tools = new MediaToolsService(ctx)
      tools.embedMetadata({ id: 'user-1' } as AuthedUser, [item], { backup: true })
      await until(() => finished().length === 1)
      const backup = join(itemCachePath, basename(target))
      const isUntouched = (path: string) => readFileSync(path).equals(readFileSync(TINY_M4B))
      expect([isUntouched(backup), isUntouched(target)]).toEqual([true, false])
      return { ...context, tools, isUntouched, backup, embeddedBytes: readFileSync(target) }
    }

    test('an encode that is cancelled', async () => {
      const { merge, item, finished, itemCachePath, target, backup, isUntouched, embeddedBytes } = await embedded()
      const { runner, running } = hangingRunner()
      const spy = spyOn(realRunner, 'ffmpeg').mockImplementation(runner.ffmpeg)
      try {
        await merge.startAudiobookMerge('user-1', item, {})
        await running
        const task = merge.pendingTaskFor(item.id)!
        expect(task.data.tempFilepath).toBe(join(itemCachePath, "It's ü #1 (2).m4b"))
        expect(existsSync(task.data.tempFilepath as string)).toBe(true) // taken before ffmpeg writes it
        await merge.cancelEncode(task)
      } finally {
        spy.mockRestore()
      }
      expect(finished()[1]).toMatchObject({ isFailed: true, error: 'Task canceled by user' })
      expect(readdirSync(itemCachePath)).toEqual([basename(target)])
      expect(isUntouched(backup)).toBe(true)
      expect(readFileSync(target).equals(embeddedBytes)).toBe(true)
    })

    test('an encode that fails', async () => {
      const { merge, item, finished, itemCachePath, target, backup, isUntouched, embeddedBytes } = await embedded()
      await merge.startAudiobookMerge('user-1', item, { codec: 'nosuchcodec' })
      await until(() => finished().length === 2)
      expect(finished()[1]).toMatchObject({ isFailed: true, error: 'Failed to merge audio files' })
      expect(readdirSync(itemCachePath)).toEqual([basename(target)])
      expect(isUntouched(backup)).toBe(true)
      expect(readFileSync(target).equals(embeddedBytes)).toBe(true)
    })

    test("an encode whose metadata embed fails names the m4b as the user knows it", async () => {
      const { merge, item, finished, itemCachePath, target, backup, isUntouched } = await embedded()
      const realFfmpeg = realRunner.ffmpeg.bind(realRunner)
      const spy = spyOn(realRunner, 'ffmpeg').mockImplementation((args, opts) => (args.includes('-map_metadata') ? Promise.resolve({ code: 1, killed: false, signal: null, stderrTail: [] }) : realFfmpeg(args, opts)))
      try {
        await merge.startAudiobookMerge('user-1', item, {})
        await until(() => finished().length === 2)
      } finally {
        spy.mockRestore()
      }
      expect(finished()[1]).toMatchObject({ isFailed: true, error: `Failed to embed metadata in file ${basename(target)}`, errorKey: 'MessageTaskFailedToEmbedMetadataInFile', errorSubs: [basename(target)] })
      expect(readdirSync(itemCachePath)).toEqual([basename(target)])
      expect(isUntouched(backup)).toBe(true)
    })

    test('encodes that finish', async () => {
      const { merge, item, finished, itemCachePath, target, backup, isUntouched, embeddedBytes } = await embedded()
      for (const n of [2, 3]) {
        await merge.startAudiobookMerge('user-1', item, { bitrate: '32k' })
        await until(() => finished().length === n)
      }
      expect(finished().map((t) => t.isFailed)).toEqual([false, false, false])
      expect(isUntouched(backup)).toBe(true)
      expect(readFileSync(join(itemCachePath, "It's ü #1.backup.m4b")).equals(embeddedBytes)).toBe(true)
      expect(readdirSync(itemCachePath).sort()).toEqual(["It's ü #1.backup (2).m4b", "It's ü #1.backup.m4b", basename(target)])
    })
  })

  test('an embed with backup that starts together with an encode does not get the name of the merged file', async () => {
    const { ctx, item, finished, itemCachePath, target } = await setup(realRunner, ["It's ü #1.m4b"])
    copyFileSync(TINY_M4B, target)
    const { runner, running } = hangingRunner()
    const realFfmpeg = realRunner.ffmpeg.bind(realRunner)
    const spy = spyOn(realRunner, 'ffmpeg').mockImplementation((args, opts) => (args.includes('-acodec') ? runner : { ffmpeg: realFfmpeg }).ffmpeg(args, opts))
    const tools = new MediaToolsService(ctx)
    try {
      tools.encodeM4b({ id: 'user-1' } as AuthedUser, item, {})
      tools.embedMetadata({ id: 'user-1' } as AuthedUser, [item], { backup: true })
      await until(() => finished().length === 1)
      await running
      await tools.cancelEncode(item.id)
    } finally {
      spy.mockRestore()
    }
    expect(readFileSync(join(itemCachePath, "It's ü #1 (2).m4b")).equals(readFileSync(TINY_M4B))).toBe(true)
  })

  /** `setup` plus a file that is not one of the book's tracks but has the m4b's name (an excluded audio file). */
  async function setupWithFileAtTarget() {
    const context = await setup()
    writeFileSync(context.target, 'not a track')
    return context
  }

  test('a library file that is not a track but has the name of the m4b is backed up, clear of an older backup', async () => {
    const { merge, item, finished, itemCachePath, libraryItemDir, target } = await setupWithFileAtTarget()
    mkdirSync(itemCachePath)
    writeFileSync(join(itemCachePath, "It's ü #1.backup.m4b"), 'older backup')
    await merge.startAudiobookMerge('user-1', item, {})
    await until(() => finished().length > 0)
    expect(finished()).toMatchObject([{ isFailed: false }])
    expect(readdirSync(itemCachePath).sort()).toEqual(['01.mp3', '02.mp3', "It's ü #1.backup (2).m4b", "It's ü #1.backup.m4b"])
    expect(readFileSync(join(itemCachePath, "It's ü #1.backup (2).m4b"), 'utf8')).toBe('not a track')
    expect(readFileSync(join(itemCachePath, "It's ü #1.backup.m4b"), 'utf8')).toBe('older backup')
    expect(readdirSync(libraryItemDir)).toEqual([basename(target)])
    expect(await durationOf(target)).toBeGreaterThan(0)
  })

  test('its backup fails: the task fails and every library file stays', async () => {
    const { merge, item, finished, itemCachePath, libraryItemDir, target } = await setupWithFileAtTarget()
    await whileBackupFails(target, async () => {
      await merge.startAudiobookMerge('user-1', item, {})
      await until(() => finished().length > 0)
    })
    expect(finished()).toMatchObject([{ isFailed: true, errorKey: 'MessageTaskFailedToBackupAudioFile', errorSubs: [basename(target)] }])
    expect(readdirSync(libraryItemDir).sort()).toEqual(['01.mp3', '02.mp3', basename(target)])
    expect(readFileSync(target, 'utf8')).toBe('not a track')
    expect(['01.mp3', '02.mp3'].map((name) => trackIn(join(libraryItemDir, name)))).toEqual([0, 1])
    expect(existsSync(join(itemCachePath, basename(target)))).toBe(false)
  })

  test("a later track's move fails: logged, that track stays in the library and the task finishes, as legacy", async () => {
    const { merge, item, finished, itemCachePath, libraryItemDir } = await setup()
    await whileBackupFails(join(libraryItemDir, '02.mp3'), async () => {
      await merge.startAudiobookMerge('user-1', item, {})
      await until(() => finished().length > 0)
    })
    expect(finished()).toMatchObject([{ isFailed: false }])
    expect(readdirSync(libraryItemDir).sort()).toEqual(['02.mp3', "It's ü #1.m4b"])
    expect(trackIn(join(libraryItemDir, '02.mp3'))).toBe(1)
  })

  /** A file goes into the item cache from another folder, as from another volume. Real paths: the embed renames to one, and a temp folder may be a symlink. */
  const entersCache = (itemCachePath: string, from: unknown, to: unknown) => {
    const [source, dest] = [from, to].map((path) => realpathSync(dirname(String(path))))
    return dest === realpathSync(itemCachePath) && source !== dest
  }

  test.each(['EXDEV', 'EPERM'])('an item cache that refuses a rename with %s gets copies', async (code) => {
    const { merge, item, finished, itemCachePath, libraryItemDir } = await setup()
    const refused: string[] = []
    const refuse = (method: 'rename' | 'copyFile' | 'link') => {
      const original = fsPromises[method] as (from: string, to: string) => Promise<void>
      return spyOn(fsPromises, method).mockImplementation((async (from: string, to: string) => {
        if (entersCache(itemCachePath, from, to)) {
          refused.push(method)
          throw Object.assign(new Error(code), { code })
        }
        return original(from, to)
      }) as never)
    }
    // A mount that answers EPERM refuses copyFile too: the bytes are streamed.
    const spies = [refuse('rename'), refuse('link'), ...(code === 'EPERM' ? [refuse('copyFile')] : [])]
    try {
      await merge.startAudiobookMerge('user-1', item, {})
      await until(() => finished().length > 0)
      expect(refused).toContain('rename')
    } finally {
      for (const spy of spies) spy.mockRestore()
    }
    expect(finished()).toMatchObject([{ isFailed: false }])
    expect(['01.mp3', '02.mp3'].map((name) => trackIn(join(itemCachePath, name)))).toEqual([0, 1])
    expect(readdirSync(libraryItemDir)).toEqual(["It's ü #1.m4b"])
  })

  test('an item cache that refuses chmod: the backups are complete, so the task finishes', async () => {
    const { merge, item, finished, itemCachePath, libraryItemDir } = await setup()
    const { chmod, link, rename } = fsPromises
    const refuse = (syscall: string, code: string) => Object.assign(new Error(`${code}: ${syscall}`), { code, syscall })
    const spies = [
      spyOn(fsPromises, 'chmod').mockImplementation(async (path, mode) => {
        if (realpathSync(dirname(String(path))) === realpathSync(itemCachePath)) throw refuse('chmod', 'EPERM')
        return chmod(path, mode)
      }),
      // Another volume, so the second track is copied too.
      spyOn(fsPromises, 'rename').mockImplementation(async (from, to) => {
        if (entersCache(itemCachePath, from, to)) throw refuse('rename', 'EXDEV')
        return rename(from, to)
      }),
      spyOn(fsPromises, 'link').mockImplementation(async (from, to) => {
        if (entersCache(itemCachePath, from, to)) throw refuse('link', 'EXDEV')
        return link(from, to)
      })
    ]
    try {
      await merge.startAudiobookMerge('user-1', item, {})
      await until(() => finished().length > 0)
      expect(spies[0]!.mock.calls).toHaveLength(4) // the embedded file, both backups and the m4b in the first track's place
    } finally {
      for (const spy of spies) spy.mockRestore()
    }
    expect(finished()).toMatchObject([{ isFailed: false }])
    expect(['01.mp3', '02.mp3'].map((name) => trackIn(join(itemCachePath, name)))).toEqual([0, 1])
    expect(readdirSync(libraryItemDir)).toEqual(["It's ü #1.m4b"])
  })

  test('an encode removes the copy that a crash left in the book folder, and no file of another name', async () => {
    const { merge, item, finished, libraryItemDir, target } = await setup()
    writeFileSync(join(libraryItemDir, `.${crypto.randomUUID()}.partial`), 'half an m4b')
    writeFileSync(join(libraryItemDir, ".It's ü #1.m4b"), 'may be the only copy')
    await merge.startAudiobookMerge('user-1', item, {})
    await until(() => finished().length > 0)
    expect(readdirSync(libraryItemDir).sort()).toEqual([".It's ü #1.m4b", basename(target)])
  })

  test('a library disk that is full when the m4b comes: the first track is whole, and nothing cut off is left for a scan', async () => {
    const { merge, item, finished, itemCachePath, libraryItemDir } = await setup()
    const { copyFile, rename } = fsPromises
    const entersLibrary = (from: unknown, to: unknown) => realpathSync(dirname(String(to))) === realpathSync(libraryItemDir) && dirname(String(from)) !== dirname(String(to))
    const copies: string[] = []
    const spies = [
      spyOn(fsPromises, 'rename').mockImplementation(async (from, to) => {
        if (entersLibrary(from, to)) throw Object.assign(new Error('EXDEV'), { code: 'EXDEV' })
        return rename(from, to)
      }),
      spyOn(fsPromises, 'copyFile').mockImplementation(async (from, to, mode) => {
        if (!entersLibrary(from, to)) return copyFile(from, to, mode)
        copies.push(basename(String(to)))
        writeFileSync(String(to), 'half')
        throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' })
      })
    ]
    try {
      await merge.startAudiobookMerge('user-1', item, {})
      await until(() => finished().length > 0)
    } finally {
      for (const spy of spies) spy.mockRestore()
    }
    expect(finished()).toMatchObject([{ isFailed: true, error: 'Failed to move m4b file' }])
    expect(copies).toEqual([expect.stringMatching(/^\.[0-9a-f-]{36}\.partial$/)]) // hidden from scans, also when a kill leaves it
    expect(readdirSync(libraryItemDir)).toEqual(['01.mp3'])
    expect(trackIn(join(libraryItemDir, '01.mp3'))).toBe(0)
    expect(['01.mp3', '02.mp3'].map((name) => trackIn(join(itemCachePath, name)))).toEqual([0, 1])
  })

  // The folders may be on a case-insensitive mount (SMB share), where names that differ only in case are one file.
  describe('names that differ only in case', () => {
    test('a first track <base>.M4B gets the .backup name and never replaces the merged file', async () => {
      const { merge, item, finished, itemCachePath, libraryItemDir, target } = await setup(realRunner, ["It's ü #1.M4B", '02.mp3'])
      await merge.startAudiobookMerge('user-1', item, {})
      await until(() => finished().length > 0)
      expect(finished()).toMatchObject([{ isFailed: false }])
      expect(readdirSync(itemCachePath).sort()).toEqual(['02.mp3', "It's ü #1.backup.M4B"])
      expect(trackIn(join(itemCachePath, "It's ü #1.backup.M4B"))).toBe(0)
      expect(readdirSync(libraryItemDir)).toEqual([basename(target)])
      expect(await durationOf(target)).toBeCloseTo(4, 0) // both tracks
    })

    test('tracks 01.mp3 and 01.MP3 of different folders get distinct backups', async () => {
      const { merge, item, finished, itemCachePath } = await setup(realRunner, ['CD1/01.mp3', 'CD2/01.MP3'])
      await merge.startAudiobookMerge('user-1', item, {})
      await until(() => finished().length > 0)
      expect(readdirSync(itemCachePath).sort()).toEqual(['01 (2).MP3', '01.mp3'])
      expect(['01.mp3', '01 (2).MP3'].map((name) => trackIn(join(itemCachePath, name)))).toEqual([0, 1])
    })

    test('a later track <base>.M4B whose backup fails: the task fails and every library file stays', async () => {
      const names = ['01.mp3', '02.mp3', "It's ü #1.M4B"]
      const { merge, item, finished, itemCachePath, libraryItemDir } = await setup(realRunner, names)
      await whileBackupFails(join(libraryItemDir, "It's ü #1.M4B"), async () => {
        await merge.startAudiobookMerge('user-1', item, {})
        await until(() => finished().length > 0)
      })
      expect(finished()).toMatchObject([{ isFailed: true, errorKey: 'MessageTaskFailedToBackupAudioFile', errorSubs: ["It's ü #1.M4B"] }])
      expect(names.map((name) => trackIn(join(libraryItemDir, name)))).toEqual([0, 1, 2])
    })

    test.skipIf(existsSync(TINY_MP3.replace('tiny.mp3', 'TINY.MP3')))('on a case-sensitive volume a file <base>.m4b next to a track <base>.M4B is backed up too', async () => {
      const { merge, item, finished, itemCachePath, target } = await setup(realRunner, ["It's ü #1.M4B", '02.mp3'])
      writeFileSync(target, 'not a track')
      await merge.startAudiobookMerge('user-1', item, {})
      await until(() => finished().length > 0)
      expect(finished()).toMatchObject([{ isFailed: false }])
      expect(trackIn(join(itemCachePath, "It's ü #1.backup.M4B"))).toBe(0)
      expect(readFileSync(join(itemCachePath, "It's ü #1.backup (2).m4b"), 'utf8')).toBe('not a track')
    })
  })

  test('a first track that is a symlink: its content is backed up, not the link', async () => {
    const { merge, item, finished, itemCachePath, libraryItemDir } = await setup()
    const elsewhere = join(dirname(libraryItemDir), 'elsewhere.mp3')
    renameSync(join(libraryItemDir, '01.mp3'), elsewhere)
    symlinkSync(elsewhere, join(libraryItemDir, '01.mp3'))
    await merge.startAudiobookMerge('user-1', item, {})
    await until(() => finished().length > 0)
    expect(lstatSync(join(itemCachePath, '01.mp3')).isSymbolicLink()).toBe(false)
    expect(trackIn(join(itemCachePath, '01.mp3'))).toBe(0)
  })

  test('stop aborts a running merge, resolves within 2 s, emits nothing after', async () => {
    const { runner, running } = hangingRunner()
    const { merge, item, calls, itemCachePath, libraryItemDir } = await setup(runner)
    await merge.startAudiobookMerge('user-1', item, {})
    await running
    const before = calls.length
    const startedAt = Date.now()
    await merge.stop()
    expect(Date.now() - startedAt).toBeLessThan(2000)
    await Bun.sleep(50)
    expect(calls.slice(before)).toEqual([])
    expect(readdirSync(itemCachePath)).toEqual([]) // half a merged file would look like a backup
    expect(readdirSync(libraryItemDir).sort()).toEqual(['01.mp3', '02.mp3'])
    await merge.startAudiobookMerge('user-1', item, {})
    expect(calls.slice(before)).toEqual([]) // refused
  })

  /** Runs an encode that is stopped in its `method` call on `source`; the stop must not end before that step has. */
  async function stopDuring(context: Awaited<ReturnType<typeof setup>>, method: 'copyFile' | 'link', source: string) {
    const { merge, item, calls } = context
    const original = fsPromises[method] as (from: string, to: string) => Promise<void>
    let stopped: Promise<void> | undefined
    let done = false
    const spy = spyOn(fsPromises, method).mockImplementation((async (from: string, to: string) => {
      if (from !== source) return original(from, to)
      stopped = merge.stop()
      await Bun.sleep(50)
      await original(from, to)
      done = true
    }) as never)
    try {
      await merge.startAudiobookMerge('user-1', item, {})
      await until(() => stopped !== undefined)
      const before = calls.length
      await stopped
      expect(done).toBe(true)
      await Bun.sleep(50)
      expect(calls.slice(before)).toEqual([])
    } finally {
      spy.mockRestore()
    }
  }

  test('stop while the files are being moved: the m4b takes its place before stop resolves', async () => {
    const context = await setup(realRunner, ['01.mp3', '02.mp3', '03.mp3'])
    await stopDuring(context, 'link', join(context.libraryItemDir, '02.mp3'))
    expect(readdirSync(context.libraryItemDir)).toEqual([basename(context.target)])
    expect(await durationOf(context.target)).toBeCloseTo(6, 0)
    expect(readdirSync(context.itemCachePath).sort()).toEqual(['01.mp3', '02.mp3', '03.mp3'])
  })

  test('stop while the first backup is copied: no file has left the library yet, so none does', async () => {
    const context = await setup()
    await stopDuring(context, 'copyFile', join(context.libraryItemDir, '01.mp3'))
    expect(readdirSync(context.libraryItemDir).sort()).toEqual(['01.mp3', '02.mp3'])
    expect(['01.mp3', '02.mp3'].map((name) => trackIn(join(context.libraryItemDir, name)))).toEqual([0, 1])
    expect(readdirSync(context.itemCachePath)).toEqual(['01.mp3'])
  })

  test('stop while the encode is being set up: no ffmpeg run, nothing emitted', async () => {
    const { merge, item, calls, itemCachePath } = await setup()
    const ffmpeg = spyOn(realRunner, 'ffmpeg')
    try {
      await merge.startAudiobookMerge('user-1', item, {})
      const before = calls.length
      await merge.stop()
      expect(readdirSync(itemCachePath)).toEqual([]) // stop waits for the set-up
      expect(ffmpeg).not.toHaveBeenCalled()
      expect(calls.slice(before)).toEqual([])
    } finally {
      ffmpeg.mockRestore()
    }
  })
})
