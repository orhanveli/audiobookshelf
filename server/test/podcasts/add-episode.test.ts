import { afterEach, beforeEach, describe, expect, setDefaultTimeout, spyOn, test, type Mock } from 'bun:test'
import { eq } from 'drizzle-orm'
import { copyFile, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import * as fsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AudioFileObject } from '../../src/db/json-types'
import { libraryItems, mediaProgresses, playlistMediaItems, podcastEpisodes, podcasts, users, type PodcastEpisodeRow } from '../../src/db/schema'
import { logger } from '../../src/lib/logger'
import type { RssPodcastEpisode } from '../../src/lib/podcast-feed'
import type { PortContext } from '../../src/ports/context'
import { PodcastDownloadService } from '../../src/podcasts/download-service'
import { PodcastEpisodeDownload } from '../../src/podcasts/episode-download'
import { libraryItemToOldJSONExpanded } from '../../src/serializers/library-item'
import { podcastEpisodeToOldJSONExpanded } from '../../src/serializers/podcast'
import type { PodcastItem } from '../../src/services/podcasts/check-new'
import { makeApp, useTempDir } from '../auth/helpers'
import { recordingPorts } from '../helpers/recording-ports'
import { rssEpisode } from './download-fixtures'

useTempDir()
setDefaultTimeout(30_000) // the first run of a cold ffprobe binary can take longer than Bun's 5 s

const TINY = join(import.meta.dir, '../fixtures/media/tiny.mp3')
const CHAPTERS = [{ id: 0, start: 0, end: 1, title: 'Intro' }]

/** `addDownloadedEpisode` is reached through a download in production; the tests here drive it directly. */
class TestService extends PodcastDownloadService {
  add(dl: PodcastEpisodeDownload): Promise<boolean> {
    return this.addDownloadedEpisode(dl)
  }
}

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

/** The fixture podcast (two undated episodes, the first in a playlist and with progress) moved to a temp folder that holds its files. */
async function setup() {
  const rec = recordingPorts()
  const { deps } = await makeApp({ ports: rec.ports })
  const { db } = deps
  const folder = await mkdtemp(join(tmpdir(), 'abs-pd3-'))
  folders.push(folder)
  const row = (await db.select().from(libraryItems).where(eq(libraryItems.mediaType, 'podcast')))[0]!
  const [one, two] = await db.select().from(podcastEpisodes).where(eq(podcastEpisodes.podcastId, row.mediaId!))
  const moved = <T extends { metadata: { path: string; filename: string } }>(file: T): T => ({ ...file, metadata: { ...file.metadata, path: join(folder, file.metadata.filename) } })
  for (const { id, audioFile } of [one!, two!]) {
    await copyFile(TINY, join(folder, audioFile!.metadata.filename))
    await db.update(podcastEpisodes).set({ audioFile: moved(audioFile!) }).where(eq(podcastEpisodes.id, id))
  }
  await db.update(libraryItems).set({ path: folder, libraryFiles: row.libraryFiles!.map(moved) }).where(eq(libraryItems.id, row.id))

  const ctx = { config: deps.config, db, libraryItems: deps.libraryItems, ports: () => rec.ports, deps: () => deps } as unknown as PortContext
  const service = new TestService(ctx, { fetchHooks: { isBlocked: () => false } })
  services.push(service)
  const item = async () => (await deps.libraryItems.getExpandedById(row.id)) as PodcastItem
  return {
    deps,
    db,
    rec,
    folder,
    service,
    item,
    one: one!,
    two: two!,
    setEpisode: (id: string, values: Partial<PodcastEpisodeRow>) => db.update(podcastEpisodes).set(values).where(eq(podcastEpisodes.id, id)),
    setPodcast: (values: Partial<typeof podcasts.$inferInsert>) => db.update(podcasts).set(values).where(eq(podcasts.id, row.mediaId!)),
    /** A finished download: `tiny.mp3` at its temporary path. */
    async downloaded(ep: Partial<RssPodcastEpisode> = {}, isAutoDownload = false) {
      const dl = PodcastEpisodeDownload.create(rssEpisode({ title: 'New', ...ep }), await item(), isAutoDownload, row.libraryId)
      await copyFile(TINY, dl.tempPath)
      return dl
    },
    events: () => rec.calls.filter((c) => c.port === 'realtime').map((c) => (c.method === 'clientEmitter' ? c.args[1] : c.args[0])),
    notified: () => rec.calls.filter((c) => c.port === 'notifications'),
    /** Everything an add writes, to show that nothing changed. */
    rows: async () => [await item(), await db.select().from(mediaProgresses), await db.select().from(playlistMediaItems)]
  }
}

const titles = (item: PodcastItem) => item.media.podcastEpisodes.map((ep) => ep.title)
const files = (item: PodcastItem) => item.libraryFiles!.map((file) => file.metadata.filename)

describe('addDownloadedEpisode', () => {
  test('the episode row holds the feed values and the probed audio file', async () => {
    const t = await setup()
    const dl = await t.downloaded({ chapters: CHAPTERS })
    expect(await t.service.add(dl)).toBe(true)

    const row = (await t.db.select().from(podcastEpisodes).where(eq(podcastEpisodes.title, 'New')))[0]!
    const { ino, size } = await stat(dl.targetPath, { bigint: true })
    expect(row).toMatchObject({
      index: null,
      season: '2',
      episode: '7',
      episodeType: 'full',
      subtitle: 'Sub',
      description: 'Desc',
      pubDate: 'Tue, 01 Oct 2024 10:00:00 GMT',
      publishedAt: new Date('2024-10-01T10:00:00Z'),
      enclosureURL: 'https://feed.test/ep1.mp3',
      enclosureSize: 1000,
      enclosureType: 'audio/mpeg',
      chapters: CHAPTERS, // tiny.mp3 has none
      extraData: { guid: 'guid-1' },
      podcastId: (await t.item()).media.id
    })
    expect(row.audioFile).toMatchObject({ index: 1, ino: String(ino), codec: 'mp3', metadata: { filename: 'New.mp3', ext: '.mp3', path: dl.targetPath, relPath: 'New.mp3', size: Number(size) } })
  })

  test('without guid, enclosure details, date and chapters', async () => {
    const t = await setup()
    expect(await t.service.add(await t.downloaded({ guid: null, publishedAt: null, chapters: [], enclosure: { url: 'https://feed.test/a.mp3' } }))).toBe(true)
    const row = (await t.db.select().from(podcastEpisodes).where(eq(podcastEpisodes.title, 'New')))[0]!
    expect(row).toMatchObject({ enclosureSize: null, enclosureType: null, publishedAt: null, chapters: [], extraData: {} })
  })

  test("the audio file's own chapters win over the feed's", async () => {
    const t = await setup()
    const dl = await t.downloaded({ chapters: CHAPTERS })
    await copyFile(join(import.meta.dir, '../fixtures/media/tiny-chapters.m4b'), dl.tempPath)
    expect(await t.service.add(dl)).toBe(true)
    const row = (await t.db.select().from(podcastEpisodes).where(eq(podcastEpisodes.title, 'New')))[0]!
    expect(row.chapters!.length).toBeGreaterThan(0)
    expect(row.chapters).toEqual(row.audioFile!.chapters as never)
    expect(row.chapters).not.toEqual(CHAPTERS)
  })

  test('the item gains the library file, its size is the sum of its files, numEpisodes follows; item_updated, then episode_added', async () => {
    const t = await setup()
    await t.db.update(libraryItems).set({ size: 1 }) // wrong, as podcasts of v2.20.0 and below have it
    const before = await t.item()
    expect(await t.service.add(await t.downloaded())).toBe(true)

    const item = await t.item()
    expect(files(item)).toEqual(['ep1.mp3', 'ep2.mp3', 'New.mp3'])
    expect(item.size).toBe(item.libraryFiles!.reduce((sum, file) => sum + file.metadata.size, 0))
    expect(item.updatedAt.valueOf()).toBeGreaterThan(before.updatedAt.valueOf())
    expect(item.media.numEpisodes).toBe(3)

    const calls = t.rec.calls.filter((c) => c.port === 'realtime')
    expect(calls.map((c) => [c.method, c.args[0]])).toEqual([
      ['libraryItemEmitter', 'item_updated'],
      ['emitter', 'episode_added']
    ])
    const json = libraryItemToOldJSONExpanded(item)
    expect<unknown>(libraryItemToOldJSONExpanded(calls[0]!.args[1] as PodcastItem)).toEqual(json)
    expect(calls[1]!.args[1]).toEqual({ ...podcastEpisodeToOldJSONExpanded(item.media.podcastEpisodes[2]!, item.id), libraryItem: json })
  })

  test('episode_added, which holds the whole item, goes only to users who may access it', async () => {
    const t = await setup()
    await t.setPodcast({ explicit: true })
    const user = (await t.db.select().from(users).where(eq(users.username, 'user')))[0]!
    const withExplicit = (accessExplicitContent: boolean) => ({ ...user, permissions: { ...user.permissions!, accessAllLibraries: true, accessAllTags: true, accessExplicitContent } })
    expect(await t.service.add(await t.downloaded())).toBe(true)
    const [, , filter] = t.rec.calls.find((c) => c.args[0] === 'episode_added')!.args as [string, unknown, ((u: typeof user) => boolean) | undefined]
    expect([filter?.(withExplicit(true)), filter?.(withExplicit(false))]).toEqual([true, false])
  })

  test('chapters that are no list, as a request can send them, count as none', async () => {
    const t = await setup()
    expect(await t.service.add(await t.downloaded({ chapters: {} as never }))).toBe(true)
    expect((await t.item()).media.podcastEpisodes[2]!.chapters).toEqual([])
  })

  test('the podcast row is saved only when numEpisodes changes', async () => {
    const t = await setup()
    const updatedAt = new Date(1000)
    await t.setPodcast({ numEpisodes: 3, updatedAt })
    expect(await t.service.add(await t.downloaded())).toBe(true)
    expect((await t.item()).media.updatedAt).toEqual(updatedAt)
  })

  const URL = 'https://feed.test/ep1.mp3' // of `rssEpisode`, as is `guid-1`
  test.each([
    ['the same guid, whatever the address', { extraData: { guid: 'guid-1' }, enclosureURL: 'https://feed.test/moved.mp3' }, {}],
    ['the same address, the feed has no guid', { extraData: { guid: 'old' }, enclosureURL: URL }, { guid: null }],
    ['the same address, the stored one has no guid', { extraData: {}, enclosureURL: URL }, {}]
  ])('a deleted episode downloaded again keeps id and progress, its stale file entry is replaced: %s', async (_name, stored, fromFeed) => {
    const t = await setup()
    await t.setEpisode(t.one.id, stored)
    await rm(join(t.folder, 'ep1.mp3'))
    expect(await t.service.add(await t.downloaded({ title: 'ep1', ...fromFeed }))).toBe(true)
    const item = await t.item()
    expect(files(item).sort()).toEqual(['ep1.mp3', 'ep2.mp3'])
    expect(titles(item).sort()).toEqual(['Episode Two', 'ep1'])
    expect(item.media.numEpisodes).toBe(2)
    const ino = String((await stat(join(t.folder, 'ep1.mp3'), { bigint: true })).ino)
    expect(item.media.podcastEpisodes.find((ep) => ep.id === t.one.id)).toMatchObject({ title: 'ep1', createdAt: t.one.createdAt, enclosureURL: URL, audioFile: { ino } })
    expect(await t.db.select().from(mediaProgresses).where(eq(mediaProgresses.mediaItemId, t.one.id))).toHaveLength(1)
    expect(await t.db.select().from(playlistMediaItems).where(eq(playlistMediaItems.mediaItemId, t.one.id))).toHaveLength(1)
    expect(t.events()).toEqual(['item_updated', 'episode_added'])
  })

  test.each([
    ['another guid, the same address', { extraData: { guid: 'old' }, enclosureURL: URL }, {}],
    ['another address, no guid', { extraData: {}, enclosureURL: 'https://feed.test/old.mp3' }, { guid: null }],
    ['nothing to compare', { extraData: {}, enclosureURL: null }, { guid: null }]
  ])('another episode at the path of a deleted one is new: the old one goes with progress and playlist entries (%s)', async (_name, stored, fromFeed) => {
    const t = await setup()
    await t.setEpisode(t.one.id, stored)
    await rm(join(t.folder, 'ep1.mp3'))
    expect(await t.service.add(await t.downloaded({ title: 'ep1', ...fromFeed }))).toBe(true)
    const item = await t.item()
    expect(files(item).sort()).toEqual(['ep1.mp3', 'ep2.mp3'])
    expect(titles(item)).toEqual(['Episode Two', 'ep1'])
    expect(item.media.numEpisodes).toBe(2)
    expect(item.media.podcastEpisodes.map((ep) => ep.id)).not.toContain(t.one.id)
    for (const { id } of item.media.podcastEpisodes) expect(await t.db.select().from(mediaProgresses).where(eq(mediaProgresses.mediaItemId, id))).toEqual([])
    expect(await t.db.select().from(mediaProgresses).where(eq(mediaProgresses.mediaItemId, t.one.id))).toEqual([])
    expect(await t.db.select().from(playlistMediaItems).where(eq(playlistMediaItems.mediaItemId, t.one.id))).toEqual([])
    expect(t.events()).toEqual(['playlist_removed', 'item_updated', 'episode_added'])
  })

  test('when the new episode cannot be written, the deleted one at its path keeps its row and progress', async () => {
    const t = await setup()
    await t.setEpisode(t.one.id, { extraData: { guid: 'old' } })
    await rm(join(t.folder, 'ep1.mp3'))
    const dl = await t.downloaded({ title: 'ep1' })
    t.deps.sqlite.run("CREATE TRIGGER broken BEFORE UPDATE ON libraryItems BEGIN SELECT RAISE(ABORT, 'disk full'); END")
    const before = await t.rows()
    expect(((await t.service.add(dl).catch((error) => error)) as Error).message).toContain('disk full')
    expect(await t.rows()).toEqual(before)
  })

  test('a name that was taken while the episode downloaded: the file there stays, the download gets another name', async () => {
    const t = await setup()
    const dl = await t.downloaded()
    const taken = dl.targetPath
    await writeFile(taken, 'mine')
    expect(await t.service.add(dl)).toBe(true)
    expect(await readFile(taken, 'utf8')).toBe('mine')
    expect(files(await t.item()).at(-1)).toBe(`New (${dl.id}).mp3`)
    expect(await readdir(t.folder)).not.toContain(dl.tempFilename)
  })

  test('a file that cannot be probed answers false and changes nothing', async () => {
    const t = await setup()
    const dl = await t.downloaded()
    await writeFile(dl.tempPath, 'no audio')
    const before = await t.rows()
    expect(await t.service.add(dl)).toBe(false)
    expect(lines('error')).toEqual([`[PodcastManager] Podcast Episode downloaded but failed to probe "${dl.tempPath}"`])
    expect(await t.rows()).toEqual(before)
    expect(t.events()).toEqual([])
  })

  test('a file that is gone gets no row, whatever the probe says', async () => {
    const t = await setup()
    const dl = await t.downloaded()
    const rename = spyOn(fsPromises, 'rename').mockImplementation((from) => rm(from)) // deleted right after it got its name
    const json = await t.deps.media.ffprobeJson(TINY)
    const probe = spyOn(t.deps.media, 'ffprobeJson').mockResolvedValue(json)
    const before = await t.rows()
    expect(await t.service.add(dl)).toBe(false)
    probe.mockRestore()
    rename.mockRestore()
    expect(await t.rows()).toEqual(before)
  })

  test('an item deleted meanwhile answers false', async () => {
    const t = await setup()
    const dl = await t.downloaded()
    await t.db.delete(libraryItems).where(eq(libraryItems.id, dl.libraryItem.id))
    expect(await t.service.add(dl)).toBe(false)
    expect(lines('error')).toContain(`[PodcastManager] Podcast episode download: library item was not found ${dl.libraryItem.id}`)
    expect(await t.db.select().from(podcastEpisodes).where(eq(podcastEpisodes.title, 'New'))).toEqual([])
  })

  test('when the rows cannot be written the download fails, the item is as it was and the complete file stays', async () => {
    const t = await setup()
    t.deps.sqlite.run("CREATE TRIGGER broken BEFORE UPDATE ON libraryItems BEGIN SELECT RAISE(ABORT, 'disk full'); END") // after the episode's insert
    const feed = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response(Bun.file(TINY)) })
    try {
      const before = await t.rows()
      t.service.downloadEpisodes(await t.item(), [rssEpisode({ title: 'New', enclosure: { url: `http://127.0.0.1:${feed.port}/new.mp3` } })])
      while (t.service.currentDownload()) await Bun.sleep(10)
      expect(await t.rows()).toEqual(before)
      expect((await readdir(t.folder)).sort()).toEqual(['New.mp3', 'ep1.mp3', 'ep2.mp3'])
      expect(log.error.mock.calls).toEqual([['[PodcastManager] Podcast Episode download failed', expect.objectContaining({ message: expect.stringContaining('disk full') })]])
      expect(t.events()).toEqual(['episode_download_started', 'episode_download_finished'])
    } finally {
      feed.stop(true)
    }
  })
})

describe('maxEpisodesToKeep', () => {
  const day = (n: number) => new Date(Date.UTC(2024, 0, n))

  test('an auto download over the limit removes the oldest dated episode with its file, playlist entries and progress', async () => {
    const t = await setup()
    await t.setPodcast({ maxEpisodesToKeep: 2 })
    await t.setEpisode(t.one.id, { publishedAt: day(1) })
    await t.setEpisode(t.two.id, { publishedAt: day(2) })
    const dl = await t.downloaded({}, true)
    expect(await t.service.add(dl)).toBe(true)

    const item = await t.item()
    expect(titles(item)).toEqual(['Episode Two', 'New'])
    expect(files(item)).toEqual(['ep2.mp3', 'New.mp3'])
    expect(item.size).toBe(item.libraryFiles!.reduce((sum, file) => sum + file.metadata.size, 0))
    expect(item.media.numEpisodes).toBe(2)
    expect((await readdir(t.folder)).sort()).toEqual(['New.mp3', 'ep2.mp3'])
    expect(await t.db.select().from(mediaProgresses).where(eq(mediaProgresses.mediaItemId, t.one.id))).toEqual([])
    expect(await t.db.select().from(playlistMediaItems).where(eq(playlistMediaItems.mediaItemId, t.one.id))).toEqual([])
    expect(t.events()).toEqual(['playlist_removed', 'item_updated', 'episode_added'])
    expect(lines('info').filter((line) => String(line).startsWith('[PodcastManager]'))).toEqual(['[PodcastManager] # of episodes (3) exceeds max episodes to keep (2)', '[PodcastManager] Deleting oldest episode "Episode One"'])
    const emitted = t.rec.calls.find((c) => c.method === 'libraryItemEmitter')!.args[1] as PodcastItem
    expect(titles(emitted)).toEqual(['Episode Two', 'New'])
    expect(files(emitted)).toEqual(['ep2.mp3', 'New.mp3'])
    expect(emitted.size).toBe(item.size)
    expect(t.notified()).toMatchObject([{ method: 'onPodcastEpisodeDownloaded', args: [{ id: item.id }, { title: 'New' }] }])
  })

  test.each([
    ['no date', null],
    ['an unreadable date', new Date(Number.NaN)]
  ])('an episode with %s is neither counted nor removed', async (_name, publishedAt) => {
    const t = await setup()
    await t.setPodcast({ maxEpisodesToKeep: 1 })
    await t.setEpisode(t.one.id, { publishedAt })
    await t.setEpisode(t.two.id, { publishedAt })
    expect(await t.service.add(await t.downloaded({}, true))).toBe(true)
    expect(titles(await t.item())).toEqual(['Episode One', 'Episode Two', 'New'])

    await t.setEpisode(t.two.id, { publishedAt: day(2) })
    expect(await t.service.add(await t.downloaded({ title: 'Newer' }, true))).toBe(true)
    expect(titles(await t.item())).toEqual(['Episode One', 'New', 'Newer'])
  })

  test('the downloaded episode stays although it is the oldest', async () => {
    const t = await setup()
    await t.setPodcast({ maxEpisodesToKeep: 1 })
    await t.setEpisode(t.two.id, { publishedAt: day(2) })
    expect(await t.service.add(await t.downloaded({ publishedAt: day(1).valueOf() }, true))).toBe(true)
    expect(titles(await t.item())).toEqual(['Episode One', 'New'])
  })

  test('a file that cannot be removed keeps its episode', async () => {
    const t = await setup()
    await t.setPodcast({ maxEpisodesToKeep: 1 })
    await t.setEpisode(t.one.id, { publishedAt: day(1) })
    const dl = await t.downloaded({}, true)
    const remove = spyOn(fsPromises, 'rm').mockRejectedValue(new Error('EACCES'))
    try {
      expect(await t.service.add(dl)).toBe(true)
    } finally {
      remove.mockRestore()
    }
    expect(titles(await t.item())).toEqual(['Episode One', 'Episode Two', 'New'])
    expect(files(await t.item())).toEqual(['ep1.mp3', 'ep2.mp3', 'New.mp3'])
    expect(lines('error')).toEqual([`[fileUtils] Failed remove file "${join(t.folder, 'ep1.mp3')}"`])
    expect(lines('warn')).toEqual(['[PodcastManager] Failed to remove oldest episode "Episode One"'])
    expect(t.events()).toEqual(['item_updated', 'episode_added'])
  })

  test('a file that is already gone does not keep its episode', async () => {
    const t = await setup()
    await t.setPodcast({ maxEpisodesToKeep: 1 })
    await t.setEpisode(t.one.id, { publishedAt: day(1) })
    await rm(join(t.folder, 'ep1.mp3'))
    expect(await t.service.add(await t.downloaded({}, true))).toBe(true)
    expect(titles(await t.item())).toEqual(['Episode Two', 'New'])
    expect(files(await t.item())).toEqual(['ep2.mp3', 'New.mp3'])
  })

  test('a file that another episode uses too stays, on disk and in the item', async () => {
    const t = await setup()
    await t.setPodcast({ maxEpisodesToKeep: 1 })
    await t.setEpisode(t.one.id, { publishedAt: day(1) })
    await t.setEpisode(t.two.id, { audioFile: (await t.item()).media.podcastEpisodes[0]!.audioFile })
    expect(await t.service.add(await t.downloaded({}, true))).toBe(true)
    expect(titles(await t.item())).toEqual(['Episode Two', 'New'])
    expect(files(await t.item())).toContain('ep1.mp3')
    expect(await readdir(t.folder)).toContain('ep1.mp3')
  })

  test('the downloaded file stays when it has the inode of the oldest episode, whose own file is gone', async () => {
    const t = await setup()
    await t.setPodcast({ maxEpisodesToKeep: 1 })
    await rm(join(t.folder, 'ep1.mp3'))
    const dl = await t.downloaded({}, true)
    const audioFile = (await t.item()).media.podcastEpisodes[0]!.audioFile as AudioFileObject
    const ino = String((await stat(dl.tempPath, { bigint: true })).ino)
    await t.setEpisode(t.one.id, { publishedAt: day(1), audioFile: { ...audioFile, ino } })
    expect(await t.service.add(dl)).toBe(true)
    expect(titles(await t.item())).toEqual(['Episode Two', 'New'])
    expect(files(await t.item())).toEqual(['ep2.mp3', 'New.mp3'])
    expect(await readdir(t.folder)).toContain('New.mp3')
  })

  test('an error while the oldest episode is removed does not fail the download', async () => {
    const t = await setup()
    await t.setPodcast({ maxEpisodesToKeep: 1 })
    await t.setEpisode(t.one.id, { publishedAt: day(1) })
    t.deps.sqlite.run("CREATE TRIGGER broken BEFORE DELETE ON podcastEpisodes BEGIN SELECT RAISE(ABORT, 'disk full'); END")
    expect(await t.service.add(await t.downloaded({}, true))).toBe(true)
    expect(lines('error')).toEqual(['[PodcastManager] Failed to remove the oldest episode of podcast "Fixture Podcast"'])
    expect(titles(await t.item())).toEqual(['Episode One', 'Episode Two', 'New'])
    expect(await t.db.select().from(mediaProgresses).where(eq(mediaProgresses.mediaItemId, t.one.id))).toHaveLength(1)
    expect(t.events()).toEqual(['item_updated', 'episode_added'])
  })

  test('an error while its playlist entries are removed is logged as such: the episode is gone, the events follow', async () => {
    const t = await setup()
    await t.setPodcast({ maxEpisodesToKeep: 1 })
    await t.setEpisode(t.one.id, { publishedAt: day(1) })
    t.deps.sqlite.run("CREATE TRIGGER broken BEFORE DELETE ON playlistMediaItems BEGIN SELECT RAISE(ABORT, 'disk full'); END")
    expect(await t.service.add(await t.downloaded({}, true))).toBe(true)
    expect(lines('error')).toEqual(['[PodcastManager] Failed to remove episode "Episode One" from playlists'])
    expect(titles(await t.item())).toEqual(['Episode Two', 'New'])
    expect(t.events()).toEqual(['item_updated', 'episode_added'])
  })

  test('a manual download never removes episodes and never notifies', async () => {
    const t = await setup()
    await t.setPodcast({ maxEpisodesToKeep: 1 })
    await t.setEpisode(t.one.id, { publishedAt: day(1) })
    expect(await t.service.add(await t.downloaded())).toBe(true)
    expect(titles(await t.item())).toEqual(['Episode One', 'Episode Two', 'New'])
    expect(t.notified()).toEqual([])
  })

  test('the notification is not waited for', async () => {
    const t = await setup()
    spyOn(t.rec.ports.notifications, 'onPodcastEpisodeDownloaded').mockReturnValue(new Promise(() => {}))
    expect(await t.service.add(await t.downloaded({}, true))).toBe(true)
  })
})

describe('stop while an episode is added', () => {
  /** Starts a real download of tiny.mp3 and waits until `reached` resolves. */
  async function startDownload(t: Awaited<ReturnType<typeof setup>>, reached: Promise<unknown>) {
    const feed = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response(Bun.file(TINY)) })
    t.service.downloadEpisodes(await t.item(), [rssEpisode({ title: 'New', enclosure: { url: `http://127.0.0.1:${feed.port}/new.mp3` } })], true)
    await reached
    feed.stop(true)
  }

  test('a hung ffprobe does not hold up the stop: no row, no event, the complete file stays', async () => {
    const t = await setup()
    const probing = Promise.withResolvers<void>()
    spyOn(t.deps.media, 'ffprobeJson').mockImplementation(() => {
      probing.resolve()
      return new Promise(() => {})
    })
    const before = await t.rows()
    await startDownload(t, probing.promise)
    const start = Date.now()
    await t.service.stop()
    expect(Date.now() - start).toBeLessThan(1000)
    expect(await t.rows()).toEqual(before)
    expect(await readdir(t.folder)).toContain('New.mp3')
    expect(t.events()).toEqual(['episode_download_started'])
    expect(lines('error')).toEqual([])
  })

  test('storage that hangs while the oldest episode is removed does not hold up the stop; the new episode stays, no event', async () => {
    const t = await setup()
    await t.setPodcast({ maxEpisodesToKeep: 1 })
    await t.setEpisode(t.one.id, { publishedAt: new Date(1000) })
    const removing = Promise.withResolvers<void>()
    const hung = Promise.withResolvers<void>()
    const remove = spyOn(fsPromises, 'rm').mockImplementation(() => {
      removing.resolve()
      return hung.promise
    })
    try {
      await startDownload(t, removing.promise)
      const start = Date.now()
      await t.service.stop()
      expect(Date.now() - start).toBeLessThan(5000)
      hung.resolve() // the file is gone after all: its row goes too
      await Bun.sleep(50)
      expect(titles(await t.item())).toEqual(['Episode Two', 'New'])
      expect(t.events()).toEqual(['episode_download_started'])
      expect(t.notified()).toEqual([])
    } finally {
      remove.mockRestore()
    }
  })
})
