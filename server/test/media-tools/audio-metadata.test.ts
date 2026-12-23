import { describe, expect, setDefaultTimeout, spyOn, test } from 'bun:test'
import { appendFileSync, chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import * as fsPromises from 'node:fs/promises'
import { basename, dirname, extname, join } from 'node:path'
import { loadConfig } from '../../src/config'
import type { AudioFileObject } from '../../src/db/json-types'
import { FfmpegRunner, type FfmpegResult, type FfmpegRunOptions } from '../../src/media/ffmpeg'
import { rawProbe } from '../../src/media/prober'
import { AudioMetadata } from '../../src/media-tools/audio-metadata'
import { ffMetadataObject } from '../../src/media-tools/ffmetadata'
import { MediaToolsService } from '../../src/media-tools/media-tools-service'
import type { TaskHandle, TaskString } from '../../src/ports'
import type { PortContext } from '../../src/ports/context'
import type { BookExpanded, LibraryItemExpanded } from '../../src/services/library-items'
import type { AuthedUser } from '../../src/services/tokens'
import { useTempDir } from '../auth/helpers'
import { fixtureItemIds, loadFixtureItem } from '../helpers/fixture-items'
import { recordingPorts } from '../helpers/recording-ports'
import { until } from '../helpers/until'

setDefaultTimeout(30_000) // the first run of a cold ffmpeg binary can take longer than Bun's 5 s

const TINY_MP3 = join(import.meta.dir, '../fixtures/media/tiny.mp3')
const TINY_M4B = join(import.meta.dir, '../fixtures/media/tiny-chapters.m4b')
const realRunner = new FfmpegRunner({ config: loadConfig({ FFMPEG_PATH: process.env.FFMPEG_PATH, FFPROBE_PATH: process.env.FFPROBE_PATH }) })
const isRoot = process.getuid?.() === 0

/** A runner whose child writes half a file and then only ends when the caller aborts it. */
function hangingRunner() {
  let started!: () => void
  const running = new Promise<void>((resolve) => (started = resolve))
  const runner = {
    ffmpeg: (args: string[], opts: FfmpegRunOptions = {}) =>
      new Promise<FfmpegResult>((resolve) => {
        writeFileSync(args.at(-1)!, 'half')
        opts.signal?.addEventListener('abort', () => {
          opts.onProgress?.({ timemark: '00:00:01', seconds: 1, targetSize: 0 }) // a last line still in the pipe
          resolve({ code: null, killed: true, signal: 'SIGKILL', stderrTail: [] })
        })
        started()
      })
  } as unknown as FfmpegRunner
  return { runner, running }
}

interface Probed {
  format: { tags: Record<string, string> }
  chapters: Array<{ tags: { title: string } }>
}
const probe = async (path: string) => (await rawProbe(realRunner, path)) as unknown as Probed
const chaptersOf = async (path: string) => (await probe(path)).chapters.map((c) => c.tags.title)
/** Which track of `book` the file is (its last byte), for a file no embed has rewritten. */
const trackIn = (path: string) => Number(readFileSync(path).toString('latin1').at(-1))

describe('AudioMetadata', () => {
  useTempDir()

  async function setup(runner: FfmpegRunner = realRunner) {
    const { deps, item: book1 } = await loadFixtureItem('book-1')
    const solo = (await deps.libraryItems.getExpandedById(fixtureItemIds().solo))!
    mkdirSync(join(deps.config.metadataPath, 'cache/items'), { recursive: true })

    /** `item` as copies of `source` in a temp folder (`names`: paths in it). */
    const place = (item: LibraryItemExpanded, names: string[], source: string) => {
      const dir = join(mkdtempSync(join(dirname(deps.config.metadataPath), 'book-')), "It's ü #1")
      mkdirSync(dir)
      const media = item.media as BookExpanded
      const template = media.audioFiles![0]!
      media.audioFiles = names.map((relPath, i): AudioFileObject => {
        const path = join(dir, relPath)
        mkdirSync(dirname(path), { recursive: true })
        copyFileSync(source, path)
        if (source === TINY_MP3) appendFileSync(path, `track ${i}`) // tells the files apart; ffmpeg drops it
        return { ...template, ino: `ino-${i}`, index: i + 1, duration: 2, mimeType: source === TINY_MP3 ? 'audio/mpeg' : 'audio/mp4', metadata: { ...template.metadata, filename: basename(path), ext: extname(path), path, relPath } }
      })
      media.duration = 2 * names.length
      media.coverPath = null
      media.chapters = [
        { id: 0, start: 0, end: 1, title: 'New; 1' },
        { id: 1, start: 1, end: 2, title: 'New 2' }
      ]
      item.path = dir
      item.isFile = false
      return { item, media, dir, paths: names.map((name) => join(dir, name)), cache: join(deps.config.metadataPath, 'cache/items', item.id) }
    }

    const { ports, calls } = recordingPorts()
    const ctx: PortContext = { ...deps, ports: () => ports, deps: () => ({ ...deps, media: runner }) }
    const finished = () => calls.filter((c) => c.port === 'tasks' && c.method === 'taskFinished').map((c) => (c.args[0] as TaskHandle).toJSON())
    return {
      ctx,
      ports,
      embed: new AudioMetadata(ctx),
      calls,
      finished,
      twoFiles: (names = ['01.mp3', '02.mp3']) => place(book1, names, TINY_MP3),
      oneFile: () => place(solo, ['Solo.m4b'], TINY_M4B)
    }
  }

  /** Every port call as `[method, event or task's item, payload]`, progress left out. */
  const eventsIn = (calls: Awaited<ReturnType<typeof setup>>['calls']) =>
    calls
      .filter((c) => (c.port === 'tasks' && c.method !== 'createTask') || c.port === 'realtime')
      .filter((c) => !String(c.args[0]).endsWith('_progress'))
      .map((c) => (c.port === 'tasks' ? [c.method, (c.args[0] as TaskHandle).data.libraryItemId] : [c.method, ...c.args]))

  test('one-file book: chapters written; two-file book: chapters only with forceEmbedChapters', async () => {
    const { embed, finished, oneFile, twoFiles } = await setup()
    const solo = oneFile()
    expect(await chaptersOf(solo.paths[0]!)).not.toContain('New; 1')
    embed.updateMetadataForItem('user-1', solo.item, {})
    await until(() => finished().length === 1)
    expect(finished()).toMatchObject([{ isFailed: false, error: null }])
    expect(await chaptersOf(solo.paths[0]!)).toEqual(['New; 1', 'New 2'])
    expect((await probe(solo.paths[0]!)).format.tags.title).toBe(solo.media.title!)

    const book = twoFiles()
    embed.updateMetadataForItem('user-1', book.item, {})
    await until(() => finished().length === 2)
    expect(await chaptersOf(book.paths[0]!)).toEqual([])
    const tags = await Promise.all(book.paths.map(async (path) => (await probe(path)).format.tags))
    expect(tags.map((t) => [t.album_artist, t.track])).toEqual([1, 2].map((n) => [ffMetadataObject(book.item, 2).album_artist!, String(n)]))
    expect(readdirSync(book.dir).sort()).toEqual(['01.mp3', '02.mp3'])

    embed.updateMetadataForItem('user-1', book.item, { forceEmbedChapters: true })
    await until(() => finished().length === 3)
    expect(finished().every((t) => !t.isFailed)).toBe(true)
    expect(await chaptersOf(book.paths[0]!)).toEqual(['New; 1', 'New 2'])
  })

  // Upstream #4505
  test('a book with more than 255 chapters keeps no Nero chapter list', async () => {
    const { embed, finished, oneFile } = await setup()
    const solo = oneFile()
    solo.media.chapters = Array.from({ length: 256 }, (_, id) => ({ id, start: id / 200, end: (id + 1) / 200, title: `C${id}` }))
    embed.updateMetadataForItem('user-1', solo.item, {})
    await until(() => finished().length === 1)
    expect(await chaptersOf(solo.paths[0]!)).toHaveLength(256)
    expect(readFileSync(solo.paths[0]!).includes('chpl')).toBe(false)
  })

  test('batch of two: the first runs, the second is queued until it has finished', async () => {
    const { ctx, calls, finished, oneFile, twoFiles } = await setup()
    const tools = new MediaToolsService(ctx)
    const [first, second] = [twoFiles(), oneFile()]
    tools.embedMetadata({ id: 'user-1' } as AuthedUser, [first.item, second.item], { backup: false, forceEmbedChapters: false })

    expect(eventsIn(calls)).toEqual([
      ['addTask', first.item.id],
      ['adminEmitter', 'metadata_embed_queue_update', { libraryItemId: second.item.id, queued: true }]
    ])
    expect(tools.queuedTaskData()).toMatchObject([{ libraryItemId: second.item.id, libraryItemDir: second.dir, userId: 'user-1' }])
    expect([first, second].map((b) => tools.isEmbedding(b.item.id))).toEqual([true, true])
    expect(tools.isEmbedding('another-item')).toBe(false)

    await until(() => finished().length === 2)
    const track = (b: typeof first, i: number) => ['track_started', 'track_finished'].map((event) => ['adminEmitter', event, { libraryItemId: b.item.id, ino: `ino-${i}` }])
    expect(eventsIn(calls)).toEqual([
      ['addTask', first.item.id],
      ['adminEmitter', 'metadata_embed_queue_update', { libraryItemId: second.item.id, queued: true }],
      ...track(first, 0),
      ...track(first, 1),
      ['taskFinished', first.item.id],
      ['emitter', 'metadata_embed_queue_update', { libraryItemId: second.item.id, queued: false }],
      ['addTask', second.item.id],
      ...track(second, 0),
      ['taskFinished', second.item.id]
    ])
    expect(tools.queuedTaskData()).toEqual([])
    expect([first, second].map((b) => tools.isEmbedding(b.item.id))).toEqual([false, false])

    const progress = calls.filter((c) => c.method === 'adminEmitter' && String(c.args[0]).endsWith('_progress')).map((c) => c.args as [string, Record<string, unknown>])
    expect(progress.length).toBeGreaterThan(0)
    for (const [event, payload] of progress) expect(Object.keys(payload)).toEqual(event === 'track_progress' ? ['libraryItemId', 'ino', 'progress'] : ['libraryItemId', 'progress'])
    const ofFirst = progress.filter(([event, p]) => event === 'task_progress' && p.libraryItemId === first.item.id).map(([, p]) => p.progress as number)
    expect(ofFirst.at(-1)).toBeGreaterThan(90) // the second of two equal files covers 50 to 100
  })

  test('task strings and data keys in legacy order', async () => {
    const { embed, calls, twoFiles } = await setup(hangingRunner().runner)
    const { item, media, dir, paths, cache } = twoFiles()
    embed.updateMetadataForItem('user-1', item, { forceEmbedChapters: true, backup: true })
    const created = calls.find((c) => c.port === 'tasks' && c.method === 'createTask')!
    const [action, title, description, showSuccess, data] = created.args as [string, TaskString, TaskString, boolean, Record<string, unknown>]
    expect([action, title, description, showSuccess]).toEqual([
      'embed-metadata',
      { text: 'Embedding Metadata', key: 'MessageTaskEmbeddingMetadata' },
      { text: `Embedding metadata in audiobook "${media.title}".`, key: 'MessageTaskEmbeddingMetadataDescription', subs: [media.title!] },
      false
    ])
    const expected = {
      libraryItemId: item.id,
      libraryItemDir: dir,
      userId: 'user-1',
      audioFiles: paths.map((path, i) => ({ index: i + 1, ino: `ino-${i}`, filename: basename(path), path, cachePath: join(cache, basename(path)), duration: 2 })),
      coverPath: null,
      metadataObject: ffMetadataObject(item, 2),
      itemCachePath: cache,
      chapters: media.chapters,
      mimeType: 'audio/mpeg',
      options: { forceEmbedChapters: true, backupFiles: true },
      duration: 4
    }
    expect(JSON.stringify(data)).toBe(JSON.stringify(expected))
    await embed.stop()
  })

  test('mixed mime types: mimeType null; a single-file item: its folder is libraryItemDir', async () => {
    const { embed, calls, twoFiles, oneFile } = await setup(hangingRunner().runner)
    const [mixed, solo] = [twoFiles(), oneFile()]
    mixed.media.audioFiles![1]!.mimeType = 'audio/mp4'
    solo.item.isFile = true
    solo.item.path = solo.paths[0]!
    for (const { item } of [mixed, solo]) embed.updateMetadataForItem('user-1', item, {})
    const data = calls.filter((c) => c.method === 'createTask').map((c) => c.args[4])
    expect(data).toMatchObject([{ mimeType: null, chapters: null }, { mimeType: 'audio/mp4', libraryItemDir: solo.dir }])
    await embed.stop()
  })

  test('without backup a cache dir it created is removed, else only ffmetadata.txt', async () => {
    const { embed, finished, twoFiles } = await setup()
    const { item, cache } = twoFiles()
    embed.updateMetadataForItem('user-1', item, {})
    await until(() => finished().length === 1)
    expect(existsSync(cache)).toBe(false)

    mkdirSync(cache)
    writeFileSync(join(cache, 'other.txt'), 'kept')
    embed.updateMetadataForItem('user-1', item, {})
    await until(() => finished().length === 2)
    expect(readdirSync(cache)).toEqual(['other.txt'])
  })

  test('a clean-up that fails is logged and the task finishes', async () => {
    const { embed, finished, twoFiles } = await setup()
    const { item, cache } = twoFiles()
    const rm = fsPromises.rm
    const spy = spyOn(fsPromises, 'rm').mockImplementation(async (path, options) => {
      if (path === join(cache, 'ffmetadata.txt')) throw Object.assign(new Error('EACCES'), { code: 'EACCES' })
      return rm(path, options)
    })
    try {
      embed.updateMetadataForItem('user-1', item, {})
      await until(() => finished().length === 1)
    } finally {
      spy.mockRestore()
    }
    expect(finished()).toMatchObject([{ isFailed: false }])
    expect(readdirSync(cache)).toEqual(['ffmetadata.txt'])
  })

  test('a book whose chapters are NULL is embedded without chapters', async () => {
    const { embed, finished, oneFile } = await setup()
    const { item, media, paths } = oneFile()
    media.chapters = null as never
    embed.updateMetadataForItem('user-1', item, {})
    await until(() => finished().length === 1)
    expect(finished()).toMatchObject([{ isFailed: false, data: { chapters: [] } }])
    expect(await chaptersOf(paths[0]!)).toEqual([])
  })

  test('a file that came into a cache dir it created stays (the backups of an encode of the same book)', async () => {
    const { embed, finished, calls, twoFiles } = await setup()
    const { item, cache } = twoFiles()
    embed.updateMetadataForItem('user-1', item, {})
    await until(() => calls.some((c) => c.args[0] === 'track_started'))
    writeFileSync(join(cache, '01.mp3'), 'backup of an encode')
    await until(() => finished().length === 1)
    expect(finished()).toMatchObject([{ isFailed: false }])
    expect(readdirSync(cache)).toEqual(['01.mp3'])
  })

  describe('backup', () => {
    test('copies each file to the cache dir before its embed and keeps it', async () => {
      const { embed, finished, twoFiles } = await setup()
      const { item, paths, cache } = twoFiles()
      const originals = paths.map((path) => readFileSync(path))
      embed.updateMetadataForItem('user-1', item, { backup: true })
      await until(() => finished().length === 1)
      expect(finished()).toMatchObject([{ isFailed: false }])
      expect(readdirSync(cache).sort()).toEqual(['01.mp3', '02.mp3', 'ffmetadata.txt']) // legacy keeps the ffmetadata too
      for (const [i, name] of ['01.mp3', '02.mp3'].entries()) expect(readFileSync(join(cache, name)).equals(originals[i]!)).toBe(true)
      expect(readFileSync(paths[0]!).equals(originals[0]!)).toBe(false)
    })

    test('same-named tracks get distinct backups, compared without case, and an existing backup is never replaced', async () => {
      const { embed, finished, twoFiles } = await setup()
      const { item, cache } = twoFiles(['CD1/01.mp3', 'CD2/01.MP3', 'CD3/02.mp3'])
      mkdirSync(cache)
      writeFileSync(join(cache, '02.mp3'), 'older backup')
      embed.updateMetadataForItem('user-1', item, { backup: true })
      await until(() => finished().length === 1)
      expect(finished()).toMatchObject([{ isFailed: false }])
      expect(readdirSync(cache).sort()).toEqual(['01 (2).MP3', '01.mp3', '02 (2).mp3', '02.mp3', 'ffmetadata.txt'])
      expect(['01.mp3', '01 (2).MP3', '02 (2).mp3'].map((name) => trackIn(join(cache, name)))).toEqual([0, 1, 2])
      expect(readFileSync(join(cache, '02.mp3'), 'utf8')).toBe('older backup')
    })

    test.each(['with hard links', 'on a mount without hard links'])('a file that takes the name during the copy (an encode of the same book) is not replaced, %s', async (mount) => {
      const { embed, finished, twoFiles } = await setup()
      const { item, cache } = twoFiles(['01.mp3'])
      const copyFile = fsPromises.copyFile
      const spies = [
        spyOn(fsPromises, 'copyFile').mockImplementation(async (src, dest) => {
          await copyFile(src, dest)
          writeFileSync(join(cache, '01.mp3'), "an encode's backup")
        }),
        ...(mount === 'with hard links' ? [] : [spyOn(fsPromises, 'link').mockRejectedValue(Object.assign(new Error('EPERM'), { code: 'EPERM' }))])
      ]
      try {
        embed.updateMetadataForItem('user-1', item, { backup: true })
        await until(() => finished().length === 1)
      } finally {
        for (const spy of spies) spy.mockRestore()
      }
      expect(finished()).toMatchObject([{ isFailed: false }])
      expect(readdirSync(cache).sort()).toEqual(['01 (2).mp3', '01.mp3', 'ffmetadata.txt'])
      expect(readFileSync(join(cache, '01.mp3'), 'utf8')).toBe("an encode's backup")
      expect(trackIn(join(cache, '01 (2).mp3'))).toBe(0)
    })

    test('a second embed keeps the untouched originals of the first', async () => {
      const { embed, finished, twoFiles } = await setup()
      const { item, cache } = twoFiles(['01.mp3'])
      for (const n of [1, 2]) {
        embed.updateMetadataForItem('user-1', item, { backup: true })
        await until(() => finished().length === n)
      }
      expect(readdirSync(cache).sort()).toEqual(['01 (2).mp3', '01.mp3', 'ffmetadata.txt'])
      expect(trackIn(join(cache, '01.mp3'))).toBe(0)
    })

    test('a failing backup fails the task before ffmpeg runs: the file is untouched and no part of the backup stays', async () => {
      const { embed, finished, twoFiles } = await setup()
      const { item, paths, cache } = twoFiles()
      const original = readFileSync(paths[0]!)
      const ffmpeg = spyOn(realRunner, 'ffmpeg')
      const copyFile = spyOn(fsPromises, 'copyFile').mockImplementation(async (_src, dest) => {
        writeFileSync(dest as string, 'half')
        throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' })
      })
      try {
        embed.updateMetadataForItem('user-1', item, { backup: true })
        await until(() => finished().length === 1)
        expect(ffmpeg).not.toHaveBeenCalled()
      } finally {
        ffmpeg.mockRestore()
        copyFile.mockRestore()
      }
      expect(finished()).toMatchObject([{ isFailed: true, error: 'Failed to backup audio file "01.mp3"', errorKey: 'MessageTaskFailedToBackupAudioFile', errorSubs: ['01.mp3'] }])
      expect(readFileSync(paths[0]!).equals(original)).toBe(true)
      expect(readdirSync(cache)).toEqual(['ffmetadata.txt'])
    })
  })

  test('a stop, or a crash, during a backup leaves no file that looks like a complete backup', async () => {
    const { embed, twoFiles } = await setup()
    const { item, paths, cache } = twoFiles()
    let copying = false
    const copyFile = spyOn(fsPromises, 'copyFile').mockImplementation((_src, dest) => {
      writeFileSync(dest as string, 'half')
      copying = true
      return new Promise(() => {}) // the process ends before the copy does
    })
    try {
      embed.updateMetadataForItem('user-1', item, { backup: true })
      await until(() => copying)
      await embed.stop()
    } finally {
      copyFile.mockRestore()
    }
    expect(readdirSync(cache).filter((name) => name !== 'ffmetadata.txt')).toEqual([expect.stringMatching(/\.partial$/)])
    expect(paths.map(trackIn)).toEqual([0, 1])
  })

  describe('failures end the task and start the next one', () => {
    type Book = ReturnType<Awaited<ReturnType<typeof setup>>['twoFiles']>
    /** Embeds a book that `spoil` breaks, then Book Solo: the failed task's JSON, once the second has succeeded. */
    async function failThenNext(spoil: (book: Book) => void, restore: (book: Book) => void = () => {}) {
      const { embed, finished, twoFiles, oneFile } = await setup()
      const [broken, next] = [twoFiles(), oneFile()]
      spoil(broken)
      try {
        embed.updateMetadataForItem('user-1', broken.item, {})
        embed.updateMetadataForItem('user-1', next.item, {})
        await until(() => finished().length === 2)
      } finally {
        restore(broken)
      }
      expect(finished()[1]).toMatchObject({ isFailed: false, data: { libraryItemId: next.item.id } })
      expect(embed.isQueuedOrProcessing(broken.item.id)).toBe(false)
      return { failed: finished()[0]!, broken }
    }

    test.skipIf(isRoot)('folder not writable', async () => {
      const { failed } = await failThenNext(
        ({ dir }) => chmodSync(dir, 0o555),
        ({ dir }) => chmodSync(dir, 0o755)
      )
      expect(failed).toMatchObject({ isFailed: true, error: 'Target directory is not writable', errorKey: 'MessageTaskTargetDirectoryNotWritable' })
    })

    test.skipIf(isRoot)('audio file not writable: no file is touched', async () => {
      const { failed, broken } = await failThenNext(({ paths }) => chmodSync(paths[1]!, 0o444))
      expect(failed).toMatchObject({ isFailed: true, error: 'Audio file "02.mp3" is not writable', errorKey: 'MessageTaskAudioFileNotWritable', errorSubs: ['02.mp3'] })
      expect(broken.paths.map(trackIn)).toEqual([0, 1])
    })

    test('cache dir cannot be created', async () => {
      const mkdir = fsPromises.mkdir
      let blocked = ''
      const spy = spyOn(fsPromises, 'mkdir').mockImplementation((async (path: string, options: undefined) => {
        if (path === blocked) throw new Error('EACCES')
        return mkdir(path, options)
      }) as never)
      try {
        const { failed } = await failThenNext(({ cache }) => (blocked = cache))
        expect(failed).toMatchObject({ isFailed: true, error: 'Failed to create cache directory', errorKey: 'MessageTaskFailedToCreateCacheDirectory' })
      } finally {
        spy.mockRestore()
      }
    })

    test('ffmetadata file cannot be written', async () => {
      const { failed } = await failThenNext(({ cache }) => writeFileSync(cache, 'a file where the folder should be'))
      expect(failed).toMatchObject({ isFailed: true, error: 'Failed to write metadata file', errorKey: 'MessageTaskFailedToWriteMetadataFile' })
    })

    test('ffmpeg fails on a file: that file stays as it was, no temp file is left', async () => {
      const { failed, broken } = await failThenNext(({ paths }) => writeFileSync(paths[1]!, 'not audio'))
      expect(failed).toMatchObject({ isFailed: true, error: 'Failed to embed metadata in file "02.mp3"', errorKey: 'MessageTaskFailedToEmbedMetadataInFile', errorSubs: ['02.mp3'] })
      expect(readFileSync(broken.paths[1]!, 'utf8')).toBe('not audio')
      expect(readdirSync(broken.dir).sort()).toEqual(['01.mp3', '02.mp3'])
    })
  })

  test('stop aborts the running embed, drops the queue, emits nothing', async () => {
    const { runner, running } = hangingRunner()
    const { embed, calls, twoFiles, oneFile } = await setup(runner)
    const [book, solo] = [twoFiles(), oneFile()]
    embed.updateMetadataForItem('user-1', book.item, {})
    embed.updateMetadataForItem('user-1', solo.item, {})
    await running
    const before = calls.length
    const startedAt = Date.now()
    await embed.stop()
    expect(Date.now() - startedAt).toBeLessThan(2000)
    await Bun.sleep(50)
    expect(calls.slice(before)).toEqual([])
    expect(embed.queuedTaskData()).toEqual([])
    expect(book.paths.map(trackIn)).toEqual([0, 1])
    expect(readdirSync(book.cache)).toEqual(['ffmetadata.txt'])
    expect(readdirSync(book.dir).sort()).toEqual(['01.mp3', '02.mp3']) // a scan would add half a file to the book
  })

  test('stop while a file is being replaced waits for that file, then ends without starting the next one', async () => {
    const { embed, calls, twoFiles } = await setup()
    const { item, paths, media } = twoFiles()
    const rename = fsPromises.rename
    let stopped: Promise<void> | undefined
    let replaced = false
    const spy = spyOn(fsPromises, 'rename').mockImplementation(async (from, to) => {
      stopped = embed.stop()
      await Bun.sleep(50)
      await rename(from, to)
      replaced = true
    })
    try {
      embed.updateMetadataForItem('user-1', item, {})
      await until(() => stopped !== undefined)
      const before = calls.length
      await stopped
      expect(replaced).toBe(true)
      await Bun.sleep(50)
      expect(calls.slice(before)).toEqual([])
    } finally {
      spy.mockRestore()
    }
    expect((await probe(paths[0]!)).format.tags.album).toStartWith(media.title!)
    expect(trackIn(paths[1]!)).toBe(1)
  })

  test('stop while the task is being set up: no ffmpeg run', async () => {
    const { embed, calls, twoFiles } = await setup()
    const ffmpeg = spyOn(realRunner, 'ffmpeg')
    try {
      embed.updateMetadataForItem('user-1', twoFiles().item, {})
      const before = calls.length
      await embed.stop()
      await Bun.sleep(100)
      expect(ffmpeg).not.toHaveBeenCalled()
      expect(calls.slice(before)).toEqual([])
    } finally {
      ffmpeg.mockRestore()
    }
  })
})
