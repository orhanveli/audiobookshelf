import { describe, expect, setDefaultTimeout, spyOn, test } from 'bun:test'
import { chmodSync, existsSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { eq, inArray } from 'drizzle-orm'
import { libraryItems, mediaProgresses, playlistMediaItems, playlists, podcastEpisodes } from '../../src/db/schema'
import { sanitize } from '../../src/lib/sanitize'
import { LibraryItemScanData } from '../../src/scanner/library-item-scan-data'
import type { PodcastExpanded } from '../../src/services/library-items'
import { useTempDir } from '../auth/helpers'
import { fixtureUser } from '../helpers/fixture-items'
import oracle from '../fixtures/scanner/legacy-scan-podcasts.json'
import { buildPodcasts, changePodcasts, PLAYED_EPISODES, PLAYLIST_EVENTS, PLAYLISTS, ScanReader, taggedMp3 } from '../fixtures/scanner/scan-library'
import { RecordingLog, renameAll, RENAMES, setup, useScanRoot } from './scan-setup'

setDefaultTimeout(30_000) // starts the real ffmpeg and ffprobe
useTempDir()
useScanRoot()

const HTML = '<p>Text<script>alert(1)</script><img src=x onerror=alert(1)></p>'

async function podcastSetup(serverSettings: object = {}) {
  const s = await setup(serverSettings, {}, 'podcast')
  const podcast = async (relPath: string) => (await s.deps.libraryItems.getExpandedById((await s.rowAt(relPath)).id))!.media as PodcastExpanded
  const titles = async (relPath: string) => (await podcast(relPath)).podcastEpisodes.map((episode) => episode.title)
  const playlistEvents = () => s.calls.filter((c) => c.method === 'clientEmitter' && PLAYLIST_EVENTS.includes(c.args[1] as string)).map((c) => c.args[1] as string)

  /** A user has started the episodes of these titles and put them in playlists. */
  const play = async (titles: string[], lists: Record<string, string[]>) => {
    const { id: userId } = await fixtureUser(s.deps, 'admin')
    const now = new Date()
    const all = (await s.deps.libraryItems.findAllExpandedWhere({ libraryId: s.libraryId })).flatMap((item) => (item.media as PodcastExpanded).podcastEpisodes)
    const find = (title: string) => all.find((episode) => episode.title === title)!
    for (const title of titles) {
      const { id, podcastId } = find(title)
      await s.deps.db.insert(mediaProgresses).values({ id: crypto.randomUUID(), mediaItemId: id, mediaItemType: 'podcastEpisode', podcastId, currentTime: 1, duration: 2, userId, createdAt: now, updatedAt: now })
    }
    for (const [name, listed] of Object.entries(lists)) {
      const playlistId = crypto.randomUUID()
      await s.deps.db.insert(playlists).values({ id: playlistId, name, libraryId: s.libraryId, userId, createdAt: now, updatedAt: now })
      for (const [i, title] of listed.entries()) await s.deps.db.insert(playlistMediaItems).values({ id: crypto.randomUUID(), mediaItemId: find(title).id, mediaItemType: 'podcastEpisode', order: i + 1, playlistId, createdAt: now })
    }
  }
  /** Two episodes, the second one played and in a playlist with the first. */
  const twoEpisodes = async () => {
    s.put('Show/a.mp3', taggedMp3({ TIT2: 'A' }))
    s.put('Show/Season 2/b.mp3', taggedMp3({ TIT2: 'B' }))
    await s.add('Show')
    await play(['A', 'B'], { List: ['A', 'B'] })
  }
  return { ...s, podcast, titles, playlistEvents, play, twoEpisodes }
}

describe('oracle: rows, metadata.json files, playlists, progress and events as legacy', () => {
  test('a first scan, then changed files', async () => {
    const s = await podcastSetup()
    buildPodcasts(s.dir)
    const reader = new ScanReader(s.deps.sqlite, s.libraryId, s.deps.config.metadataPath, s.dir)
    const added = new RecordingLog()
    const ignored: string[] = []
    for (const data of await s.found()) if (!(await s.sc.podcasts.scanNewPodcastLibraryItem(data, s.settings, added))) ignored.push(data.relPath)
    expect(ignored).toEqual(['Broken'])
    expect(added.lines).toContain('Library item at path "Broken" has no audio files - ignoring')
    expect(reader.readPodcasts()).toEqual(oracle.added.rows as never)

    await s.play(PLAYED_EPISODES, PLAYLISTS)
    changePodcasts(s.dir)
    const updated = new RecordingLog()
    for (const existing of await s.deps.db.select().from(libraryItems).where(eq(libraryItems.libraryId, s.libraryId))) {
      expect((await s.rescan(existing.relPath!, updated)).wasUpdated).toBe(true)
    }
    expect(reader.readPodcasts()).toEqual(oracle.updated.rows as never)
    expect(s.playlistEvents()).toEqual(oracle.updated.events)
    expect(updated.lines).toContain('Removed 1 media progress for episodes')
    expect(updated.lines).toContain('Podcast episode "Episode Two" audio file was removed')
    expect(updated.lines).toContain('Podcast episode "Episode One, again" keys changed [audioFile, description, subtitle, publishedAt, pubDate, season, episode, title, episodeType]')
    expect(updated.lines).toContain('New Podcast episode "Episode Three" added')
  })
})

describe('scanNewPodcastLibraryItem', () => {
  test('answers the saved item with its episodes, and fills the filter data', async () => {
    const s = await podcastSetup()
    s.put('Show/a.mp3', taggedMp3({ TIT2: 'A' }))
    s.put('Show/metadata.json', JSON.stringify({ title: 'The Show', genres: ['G'], tags: ['T'] }))
    const item = (await s.add('Show'))!
    expect(item).toEqual((await s.deps.libraryItems.getExpandedById(item.id))!)
    expect(item).toMatchObject({ title: 'The Show', titleIgnorePrefix: 'Show', media: { numEpisodes: 1, podcastEpisodes: [{ title: 'A', audioFile: { index: 1 } }] } })
    expect(s.deps.filterData.get(s.libraryId)).toMatchObject({ genres: ['G'], tags: ['T'] })
  })

  test('HTML in both descriptions is stored as legacy sanitizes it, also on a rescan', async () => {
    const s = await podcastSetup()
    s.put('Show/a.mp3', taggedMp3({ TIT2: 'A', COMM: HTML }))
    s.put('Show/metadata.json', JSON.stringify({ description: HTML }))
    await s.add('Show')
    const clean = sanitize(HTML)
    expect(clean).toBe('<p>Text</p>')
    expect(await s.podcast('Show')).toMatchObject({ description: clean, podcastEpisodes: [{ description: clean }] })
    s.put('Show/a.mp3', taggedMp3({ TIT2: 'A', COMM: `${HTML}2` }))
    s.put('Show/b.mp3', taggedMp3({ TIT2: 'B', COMM: `${HTML}3` }))
    s.put('Show/metadata.json', JSON.stringify({ description: `${HTML}4` }))
    await s.rescan('Show')
    expect(await s.podcast('Show')).toMatchObject({ description: `${clean}4`, podcastEpisodes: [{ description: `${clean}2` }, { description: `${clean}3` }] })
  })

  test.each(['constructor', '__proto__', 'toString'])('a genre, tag and episode named %s', async (name) => {
    const s = await podcastSetup()
    s.put('Show/a.mp3', taggedMp3({ TIT2: name }))
    s.put('Show/metadata.json', JSON.stringify({ genres: [name], tags: [name] }))
    await s.add('Show')
    expect(await s.podcast('Show')).toMatchObject({ genres: [name], tags: [name], podcastEpisodes: [{ title: name }] })
  })
})

describe('rescanExistingPodcastLibraryItem', () => {
  test('nothing changed: no write, wasUpdated false', async () => {
    const s = await podcastSetup()
    await s.twoEpisodes()
    const before = s.dump()
    expect((await s.rescan('Show')).wasUpdated).toBe(false)
    expect(s.dump()).toEqual(before)
  })

  test('saves what checkLibraryItemData changed on the row, without the title it holds', async () => {
    const s = await podcastSetup()
    await s.twoEpisodes()
    s.put('Show/notes.txt', 'new file')
    s.put('Show/metadata.json', JSON.stringify({ title: 'The New Title' }))
    const { libraryItem } = await s.rescan('Show')
    const row = await s.rowAt('Show')
    expect(row.libraryFiles!.map((lf) => lf.metadata.filename).sort()).toEqual(['a.mp3', 'b.mp3', 'metadata.json', 'notes.txt'])
    expect(row).toMatchObject({ title: 'The New Title', titleIgnorePrefix: 'New Title' })
    expect(libraryItem).toMatchObject({ title: 'The New Title', titleIgnorePrefix: 'New Title' })
  })

  test('a file replaced by rename (new inode, same path) keeps the episode, its progress and what the file does not say', async () => {
    const s = await podcastSetup()
    await s.twoEpisodes()
    const [before] = (await s.podcast('Show')).podcastEpisodes
    await s.deps.db.update(podcastEpisodes).set({ description: 'by hand', publishedAt: new Date(5), enclosureURL: 'https://example.com/a' }).where(eq(podcastEpisodes.id, before!.id))
    s.put('Show/a.tmp', taggedMp3({ TIT2: 'A2' }))
    renameSync(join(s.dir, 'Show/a.tmp'), join(s.dir, 'Show/a.mp3'))
    expect((await s.rescan('Show')).wasUpdated).toBe(true)
    const [after] = (await s.podcast('Show')).podcastEpisodes
    const ino = String(statSync(join(s.dir, 'Show/a.mp3'), { bigint: true }).ino)
    expect(after).toMatchObject({ id: before!.id, title: 'A2', description: 'by hand', publishedAt: new Date(5), enclosureURL: 'https://example.com/a', audioFile: { ino } })
    expect(ino).not.toBe(before!.audioFile!.ino)
    expect(await s.deps.db.select().from(mediaProgresses).where(eq(mediaProgresses.mediaItemId, before!.id))).toHaveLength(1)
  })

  test('storeMetadataWithItem: metadata.json goes into the folder and the item lists it', async () => {
    const s = await podcastSetup({ storeMetadataWithItem: true })
    await s.twoEpisodes()
    s.put('Show/c.mp3', taggedMp3({ TIT2: 'C' }))
    await s.rescan('Show')
    expect(JSON.parse(readFileSync(join(s.dir, 'Show/metadata.json'), 'utf8'))).toMatchObject({ title: 'Show', podcastType: 'episodic' })
    expect((await s.rowAt('Show')).libraryFiles!.map((lf) => lf.metadata.filename).sort()).toEqual(['a.mp3', 'b.mp3', 'c.mp3', 'metadata.json'])
  })

  test('text from files is cut in the scan log', async () => {
    const s = await podcastSetup()
    await s.twoEpisodes()
    const long = 'x'.repeat(100_000)
    const log = new RecordingLog()
    s.put('Show/a.mp3', taggedMp3({ TIT2: long, TALB: long, TCON: long, COMM: long, TDRC: long, 'episode-type': long }))
    s.put('Show/c.mp3', taggedMp3({ TIT2: long }))
    s.put('Show/metadata.json', JSON.stringify({ title: long, description: long, genres: [long], tags: [long] }))
    await s.rescan('Show', log)
    s.put('Show/metadata.json', JSON.stringify({ title: 'Short', description: 'short', genres: ['g'], tags: ['t'] }))
    rmSync(join(s.dir, 'Show/a.mp3'))
    await s.rescan('Show', log)
    expect(await s.titles('Show')).toEqual(['B', long])
    expect(Math.max(...log.lines.map((line) => line.length))).toBeLessThanOrEqual(10_000)
  })
})

// Upstream #5568.
describe('episodes whose stored inode is old (not as legacy)', () => {
  const oldInodes = async (inoOf: (title: string) => string) => {
    const s = await podcastSetup()
    await s.twoEpisodes()
    const before = (await s.podcast('Show')).podcastEpisodes
    for (const { id, title, audioFile } of before) await s.deps.db.update(podcastEpisodes).set({ audioFile: { ...audioFile!, ino: inoOf(title!) } }).where(eq(podcastEpisodes.id, id))
    const progress = () => s.deps.db.select().from(mediaProgresses).where(inArray(mediaProgresses.mediaItemId, before.map(({ id }) => id)))
    return { ...s, before, progress }
  }

  test('the inode is replaced without probing the file', async () => {
    const s = await oldInodes((title) => `old ${title}`)
    const probe = spyOn(s.deps.media, 'ffprobeJson')
    expect((await s.rescan('Show')).wasUpdated).toBe(true)
    expect(probe).not.toHaveBeenCalled()
    expect((await s.podcast('Show')).podcastEpisodes.map(({ id, audioFile }) => [id, audioFile])).toEqual(s.before.map(({ id, audioFile }) => [id, audioFile]))
    expect((await s.rescan('Show')).wasUpdated).toBe(false)
  })

  test('the folder is renamed: the episodes follow with their progress', async () => {
    const s = await oldInodes((title) => `old ${title}`)
    renameSync(join(s.dir, 'Show'), join(s.dir, 'Renamed'))
    const [data] = await s.found()
    await s.rescanWith(await s.rowAt('Show'), data!)
    expect((await s.podcast('Renamed')).podcastEpisodes.map(({ id, audioFile }) => [id, audioFile!.metadata.path])).toEqual(s.before.map(({ id }, i) => [id, join(s.dir, ['Renamed/a.mp3', 'Renamed/Season 2/b.mp3'][i]!)]))
    expect(await s.progress()).toHaveLength(2)
  })

  test('a deleted file had the inode an episode still holds: that episode and its progress stay', async () => {
    const s = await podcastSetup()
    await s.twoEpisodes()
    const [a, b] = (await s.podcast('Show')).podcastEpisodes
    await s.deps.db.update(podcastEpisodes).set({ audioFile: { ...a!.audioFile!, ino: b!.audioFile!.ino } }).where(eq(podcastEpisodes.id, a!.id))
    rmSync(join(s.dir, 'Show/Season 2'), { recursive: true })
    await s.rescan('Show')
    expect((await s.podcast('Show')).podcastEpisodes).toMatchObject([{ id: a!.id, audioFile: { ino: a!.audioFile!.ino } }])
    expect(await s.deps.db.select().from(mediaProgresses).where(eq(mediaProgresses.mediaItemId, a!.id))).toHaveLength(1)
  })

  test('an episode file moved over that of another one: both episodes keep their progress', async () => {
    const s = await podcastSetup()
    await s.twoEpisodes()
    const before = (await s.podcast('Show')).podcastEpisodes
    renameSync(join(s.dir, 'Show/Season 2/b.mp3'), join(s.dir, 'Show/a.mp3'))
    await s.rescan('Show')
    const path = join(s.dir, 'Show/a.mp3')
    expect((await s.podcast('Show')).podcastEpisodes.map(({ id, audioFile }) => [id, audioFile!.metadata.path]).sort()).toEqual(before.map(({ id }) => [id, path]).sort())
    expect(await s.deps.db.select().from(mediaProgresses).where(inArray(mediaProgresses.mediaItemId, before.map(({ id }) => id)))).toHaveLength(2)

    // Two episodes with one file, as legacy databases have them: both follow the folder.
    renameSync(join(s.dir, 'Show'), join(s.dir, 'Renamed'))
    await s.rescanWith(await s.rowAt('Show'), (await s.found())[0]!)
    expect((await s.podcast('Renamed')).podcastEpisodes.map(({ id, audioFile }) => [id, audioFile!.metadata.path]).sort()).toEqual(before.map(({ id }) => [id, join(s.dir, 'Renamed/a.mp3')]).sort())
    expect((await s.rescan('Renamed')).wasUpdated).toBe(false)
  })

  test('two episodes with the same path and old inodes, in a renamed folder: both follow', async () => {
    const s = await podcastSetup()
    await s.twoEpisodes()
    const [a, b] = (await s.podcast('Show')).podcastEpisodes
    for (const { id } of [a!, b!]) await s.deps.db.update(podcastEpisodes).set({ audioFile: { ...a!.audioFile!, ino: 'old' } }).where(eq(podcastEpisodes.id, id))
    renameSync(join(s.dir, 'Show'), join(s.dir, 'Renamed'))
    await s.rescanWith(await s.rowAt('Show'), (await s.found())[0]!)
    const paths = new Map((await s.podcast('Renamed')).podcastEpisodes.map(({ id, audioFile }) => [id, audioFile!.metadata.path]))
    expect([paths.get(a!.id), paths.get(b!.id)]).toEqual([join(s.dir, 'Renamed/a.mp3'), join(s.dir, 'Renamed/a.mp3')])
  })

  test('all inodes on disk are new: they are replaced without probing the files', async () => {
    const s = await oldInodes((title) => `old ${title}`)
    const { id, libraryFiles } = await s.rowAt('Show')
    await s.deps.db.update(libraryItems).set({ libraryFiles: libraryFiles!.map((lf) => ({ ...lf, ino: `old ${lf.ino}` })) }).where(eq(libraryItems.id, id))
    const probe = spyOn(s.deps.media, 'ffprobeJson')
    await s.rescan('Show')
    expect(probe).not.toHaveBeenCalled()
    expect((await s.podcast('Show')).podcastEpisodes.map((episode) => [episode.id, episode.audioFile])).toEqual(s.before.map((episode) => [episode.id, episode.audioFile]))
    expect(await s.progress()).toHaveLength(2)
  })

  test('a renamed file whose episode has the old inode of a deleted one: the episode follows', async () => {
    const s = await podcastSetup()
    await s.twoEpisodes()
    const [a, b] = (await s.podcast('Show')).podcastEpisodes
    await s.deps.db.update(podcastEpisodes).set({ audioFile: { ...a!.audioFile!, ino: b!.audioFile!.ino } }).where(eq(podcastEpisodes.id, a!.id))
    renameSync(join(s.dir, 'Show/a.mp3'), join(s.dir, 'Show/c.mp3'))
    rmSync(join(s.dir, 'Show/Season 2'), { recursive: true })
    await s.rescan('Show')
    expect((await s.podcast('Show')).podcastEpisodes).toMatchObject([{ id: a!.id, audioFile: { ino: a!.audioFile!.ino, metadata: { path: join(s.dir, 'Show/c.mp3') } } }])
    expect(await s.deps.db.select().from(mediaProgresses).where(eq(mediaProgresses.mediaItemId, a!.id))).toHaveLength(1)
  })

  test.each(RENAMES)('$name: every episode keeps its progress and has a file that exists, and a second rescan changes nothing', async ({ renames, after, episodes }) => {
    const s = await podcastSetup()
    const names = ['01.mp3', '02.mp3', '03.mp3'].slice(0, episodes.length)
    for (const name of names) s.put(`Show/${name}`, taggedMp3({ TIT2: name }))
    await s.add('Show')
    await s.play(names, { List: names })
    const ids = (await s.podcast('Show')).podcastEpisodes.sort((a, b) => (a.title! < b.title! ? -1 : 1)).map(({ id }) => id)
    renameAll(join(s.dir, 'Show'), renames)
    await s.rescan('Show')

    const stored = (await s.podcast('Show')).podcastEpisodes
    const fileOf = (path: string) => [path, String(statSync(path, { bigint: true }).ino)]
    const files = new Map(stored.map(({ id, audioFile }) => [id, [audioFile!.metadata.path, audioFile!.ino]]))
    expect(ids.map((id) => files.get(id))).toEqual(episodes.map((name) => fileOf(join(s.dir, 'Show', name))))
    // A file that no episode has gets a new one.
    const added = Object.keys(after).filter((name) => !episodes.includes(name))
    expect(stored.filter(({ id }) => !ids.includes(id)).map(({ audioFile }) => audioFile!.metadata.filename).sort()).toEqual(added)
    expect(await s.deps.db.select().from(mediaProgresses).where(inArray(mediaProgresses.mediaItemId, ids))).toHaveLength(ids.length)
    expect(await s.deps.db.select().from(playlistMediaItems).where(inArray(playlistMediaItems.mediaItemId, ids))).toHaveLength(ids.length)

    const before = s.dump()
    expect((await s.rescan('Show')).wasUpdated).toBe(false)
    expect(s.dump()).toEqual(before)
  })
})

describe('episodes whose files the scan did not find', () => {
  test('the files are gone: the episodes go with their progress and playlist entries', async () => {
    const s = await podcastSetup()
    await s.twoEpisodes()
    rmSync(join(s.dir, 'Show/Season 2'), { recursive: true })
    const { libraryItem, wasUpdated } = await s.rescan('Show')
    expect(wasUpdated).toBe(true)
    expect((libraryItem.media as PodcastExpanded).podcastEpisodes.map((episode) => episode.title)).toEqual(['A'])
    expect((libraryItem.media as PodcastExpanded).numEpisodes).toBe(1)
    const sent = s.calls.filter((c) => c.method === 'clientEmitter')
    expect(sent.map((c) => c.args[1])).toEqual(['playlist_updated'])
    expect(sent[0]!.args[2]).toMatchObject({ name: 'List', items: [{ libraryItemId: libraryItem.id, episode: { title: 'A' } }] })
    expect((sent[0]!.args[2] as { items: unknown[] }).items).toHaveLength(1)
  })

  test('the folder holds other files but no episode: all go, the podcast stays (as legacy)', async () => {
    const s = await podcastSetup()
    await s.twoEpisodes()
    const [data] = await s.found()
    rmSync(join(s.dir, 'Show/Season 2'), { recursive: true })
    rmSync(join(s.dir, 'Show/a.mp3'))
    s.put('Show/notes.txt', 'text')
    await s.rescanWith(await s.rowAt('Show'), new LibraryItemScanData({ ...data!, libraryFiles: [] }))
    expect(await s.titles('Show')).toEqual([])
    expect(await s.rowAt('Show')).toMatchObject({ isMissing: false, libraryFiles: [] })
  })

  test('a file the user hides with .ignore: its episode goes (as legacy)', async () => {
    const s = await podcastSetup()
    await s.twoEpisodes()
    s.put('Show/Season 2/.ignore', '')
    await s.rescan('Show')
    expect(await s.titles('Show')).toEqual(['A'])
  })

  test('the folder was renamed and a file in it replaced: the new paths are saved, that episode is removed and added again (as legacy)', async () => {
    const s = await podcastSetup()
    await s.twoEpisodes()
    const before = (await s.podcast('Show')).podcastEpisodes
    renameSync(join(s.dir, 'Show'), join(s.dir, 'Renamed'))
    s.put('Renamed/Season 2/b.tmp', taggedMp3({ TIT2: 'B2' }))
    renameSync(join(s.dir, 'Renamed/Season 2/b.tmp'), join(s.dir, 'Renamed/Season 2/b.mp3'))
    const [data] = await s.found()
    expect((await s.rescanWith(await s.rowAt('Show'), data!)).wasUpdated).toBe(true)
    const after = (await s.podcast('Renamed')).podcastEpisodes
    expect(after.map((episode) => [episode.title, episode.audioFile!.metadata.path])).toEqual([
      ['A', join(s.dir, 'Renamed/a.mp3')],
      ['B2', join(s.dir, 'Renamed/Season 2/b.mp3')]
    ])
    expect(after[0]!.id).toBe(before[0]!.id)
    expect(after[1]!.id).not.toBe(before[1]!.id)
    expect((await s.rescan('Renamed')).wasUpdated).toBe(false)
  })

  const keepsEverything = async (s: Awaited<ReturnType<typeof podcastSetup>>, data: LibraryItemScanData) => {
    const before = s.dump()
    const log = new RecordingLog()
    const { libraryItem, wasUpdated } = await s.rescanWith(await s.rowAt('Show'), data, log)
    expect(wasUpdated).toBe(false)
    expect(libraryItem).toEqual((await s.deps.libraryItems.getExpandedById(libraryItem.id))!)
    expect(s.dump()).toEqual(before)
    expect(s.playlistEvents()).toEqual([])
    expect(log.lines.at(-1)).toMatch(/^Podcast "Show" could not be read completely \(".*"\) - nothing changed$/)
  }

  test('the podcast folder has vanished (unmounted share): nothing changes, and the next scan finds everything', async () => {
    const s = await podcastSetup()
    await s.twoEpisodes()
    const [data] = await s.found()
    renameSync(join(s.dir, 'Show'), join(s.dir, 'away'))
    // What legacy's scan of one item makes of a folder it cannot read.
    await keepsEverything(s, new LibraryItemScanData({ ...data!, ino: undefined as never, mtimeMs: 0, ctimeMs: 0, birthtimeMs: 0, libraryFiles: [] }))
    renameSync(join(s.dir, 'away'), join(s.dir, 'Show'))
    await s.rescan('Show')
    expect(await s.titles('Show')).toEqual(['A', 'B'])
  })

  test('the podcast folder is empty (its own mount point, not mounted): nothing changes', async () => {
    const s = await podcastSetup()
    await s.twoEpisodes()
    const [data] = await s.found()
    rmSync(join(s.dir, 'Show/Season 2'), { recursive: true })
    rmSync(join(s.dir, 'Show/a.mp3'))
    await keepsEverything(s, new LibraryItemScanData({ ...data!, libraryFiles: [] }))
  })

  test('the files are back since the scan listed the folder: nothing changes', async () => {
    const s = await podcastSetup()
    await s.twoEpisodes()
    const [data] = await s.found()
    await keepsEverything(s, new LibraryItemScanData({ ...data!, libraryFiles: data!.libraryFiles.filter((lf) => lf.metadata.filename !== 'b.mp3') }))
  })

  // As root every folder can be read.
  test.skipIf(process.getuid?.() === 0).each([
    ['cannot be listed', 0o300],
    ['cannot be entered', 0o600],
    ['cannot be read at all', 0o000]
  ])('a season folder %s: nothing changes', async (_name, mode) => {
    const s = await podcastSetup()
    await s.twoEpisodes()
    const season = join(s.dir, 'Show/Season 2')
    chmodSync(season, mode)
    try {
      const [data] = await s.found()
      expect(data!.libraryFiles.map((lf) => lf.metadata.filename)).toEqual(['a.mp3'])
      await keepsEverything(s, data!)
    } finally {
      chmodSync(season, 0o700)
    }
  })

  // The file and its own folder can be read, but the scan never got there.
  test.skipIf(process.getuid?.() === 0)('a folder further up cannot be listed: nothing changes', async () => {
    const s = await podcastSetup()
    s.put('Show/a.mp3', taggedMp3({ TIT2: 'A' }))
    s.put('Show/Season 2/Part 1/b.mp3', taggedMp3({ TIT2: 'B' }))
    await s.add('Show')
    await s.play(['B'], { List: ['A', 'B'] })
    const season = join(s.dir, 'Show/Season 2')
    chmodSync(season, 0o300)
    try {
      const [data] = await s.found()
      expect(data!.libraryFiles.map((lf) => lf.metadata.filename)).toEqual(['a.mp3'])
      await keepsEverything(s, data!)
    } finally {
      chmodSync(season, 0o700)
    }
  })
})

describe('a failure inside one item', () => {
  const failOn = (s: Awaited<ReturnType<typeof setup>>, when: string) => s.deps.sqlite.run(`CREATE TEMP TRIGGER fail ${when} BEGIN SELECT RAISE(ABORT, 'disk full'); END`)
  const heal = (s: Awaited<ReturnType<typeof setup>>) => s.deps.sqlite.run('DROP TRIGGER fail')

  test.each([
    ['before the first write', 'BEFORE INSERT ON podcasts'],
    ['at the second episode', "BEFORE INSERT ON podcastEpisodes WHEN NEW.title = 'B'"],
    ['after the last write', 'AFTER INSERT ON libraryItems']
  ])('new item, %s: rejects, no rows, files or filter data, and the next scan adds it', async (_name, when) => {
    const s = await podcastSetup()
    s.putMedia('Show/a.m4b', 'tiny-chapters.m4b') // has a cover
    s.put('Show/b.mp3', taggedMp3({ TIT2: 'B' }))
    s.put('Show/metadata.json', JSON.stringify({ genres: ['G'] }))
    const before = s.dump()
    const filterData = structuredClone(s.deps.filterData.get(s.libraryId))
    failOn(s, when)
    await expect(s.add('Show')).rejects.toThrow('disk full')
    expect(s.dump()).toEqual(before)
    expect(s.deps.filterData.get(s.libraryId)).toEqual(filterData)
    const itemsDir = join(s.deps.config.metadataPath, 'items')
    expect(existsSync(itemsDir) ? readdirSync(itemsDir) : []).toEqual([])
    heal(s)
    const item = (await s.add('Show'))!
    expect(existsSync(item.media.coverPath!)).toBe(true)
  })

  test.each([
    ['before the first write', 'BEFORE DELETE ON mediaProgresses'],
    ['before the last write', 'BEFORE UPDATE OF libraryFiles ON libraryItems'],
    ['after the last write', 'AFTER UPDATE OF libraryFiles ON libraryItems']
  ])('existing item, %s: rejects, rows and playlists are as before, and the next scan applies everything', async (_name, when) => {
    const s = await podcastSetup()
    await s.twoEpisodes()
    const { id } = await s.rowAt('Show')
    s.putMedia('Show/a.mp3', 'tiny-chapters.m4b') // has a cover
    s.put('Show/c.mp3', taggedMp3({ TIT2: 'C' })) // before the removal, as in changePodcasts
    rmSync(join(s.dir, 'Show/Season 2'), { recursive: true })
    const before = s.dump()
    failOn(s, when)
    await expect(s.rescan('Show')).rejects.toThrow('disk full')
    expect(s.dump()).toEqual(before)
    expect(s.playlistEvents()).toEqual([])
    expect(readdirSync(s.metadataDir(id))).toEqual(['metadata.json'])
    heal(s)
    expect((await s.rescan('Show')).wasUpdated).toBe(true)
    expect(await s.titles('Show')).toEqual(['Tiny Chapters', 'C'])
    // As legacy: the new chapters are only in the audio file.
    expect((await s.podcast('Show')).podcastEpisodes[0]).toMatchObject({ chapters: [], audioFile: { chapters: [{ title: 'Chapter 1' }, { title: 'Chapter 2' }] } })
    expect((await s.podcast('Show')).coverPath).toBe(join(s.metadataDir(id), 'cover.png'))
    expect(s.playlistEvents()).toEqual(['playlist_updated'])
  })

  test('an error after the commit rejects with the changes saved', async () => {
    const s = await podcastSetup()
    await s.twoEpisodes()
    rmSync(join(s.dir, 'Show/Season 2'), { recursive: true })
    spyOn(s.deps.ports.realtime, 'clientEmitter').mockImplementationOnce(() => {
      throw new Error('emit failed')
    })
    await expect(s.rescan('Show')).rejects.toThrow('emit failed')
    expect(await s.titles('Show')).toEqual(['A'])
  })
})

describe('cover', () => {
  // Upstream #5438.
  test('one replaced under its name: the cached versions go and the podcast counts as updated (not as legacy)', async () => {
    const s = await podcastSetup()
    s.put('Show/a.mp3', taggedMp3({}))
    s.put('Show/cover.jpg', 'image')
    const { id } = (await s.add('Show'))!
    const purged = spyOn(s.deps.areas.items.cache, 'purgeCoverCache')
    s.put('Show/cover.jpg', 'another image')
    expect((await s.rescan('Show')).wasUpdated).toBe(true)
    expect(purged.mock.calls).toEqual([[id]])
    expect((await s.rescan('Show')).wasUpdated).toBe(false)
  })

  test('a removed one is dropped, a renamed one followed, and an image is picked when there is none', async () => {
    const s = await podcastSetup()
    s.put('Show/a.mp3', taggedMp3({}))
    s.put('Show/art.jpg', 'image')
    await s.add('Show')
    expect((await s.podcast('Show')).coverPath).toBe(join(s.dir, 'Show/art.jpg'))
    renameSync(join(s.dir, 'Show/art.jpg'), join(s.dir, 'Show/other.jpg'))
    await s.rescan('Show')
    expect((await s.podcast('Show')).coverPath).toBe(join(s.dir, 'Show/other.jpg'))
    rmSync(join(s.dir, 'Show/other.jpg'))
    await s.rescan('Show')
    expect((await s.podcast('Show')).coverPath).toBeNull()
    s.put('Show/b.jpg', 'image')
    s.put('Show/cover.jpg', 'image')
    await s.rescan('Show')
    expect((await s.podcast('Show')).coverPath).toBe(join(s.dir, 'Show/cover.jpg'))
  })
})
