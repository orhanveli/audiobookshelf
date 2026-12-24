// What the book and podcast scanner tests share.
import { afterAll, beforeAll } from 'bun:test'
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { eq } from 'drizzle-orm'
import type { LibrarySettings } from '../../src/db/json-types'
import { libraries, libraryFolders, libraryItems, type LibraryItemRow } from '../../src/db/schema'
import type { PortContext } from '../../src/ports/context'
import { createScanContext } from '../../src/scanner/context'
import { getFileTimestampsWithIno, recurseFiles } from '../../src/scanner/file-utils'
import { LibraryItemScanData } from '../../src/scanner/library-item-scan-data'
import { ScanLogger } from '../../src/scanner/scan-log'
import { buildLibraryFile, getDataFromMediaDir, groupFileItemsIntoLibraryItemDirs } from '../../src/scanner/scandir'
import { defaultLibrarySettings } from '../../src/services/libraries/writes'
import type { BookExpanded } from '../../src/services/library-items'
import { makeApp } from '../auth/helpers'
import { recordingPorts } from '../helpers/recording-ports'
import { SCAN_EVENTS } from '../fixtures/scanner/scan-library'

export const MEDIA = join(import.meta.dir, '../fixtures/media')

/** Holds the libraries of one test file. */
export let root: string
/** Call once at the top of a test file that uses `setup` or `root`. */
export function useScanRoot(): void {
  beforeAll(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'abs-item-scanner-')))
  })
  afterAll(() => rmSync(root, { recursive: true, force: true }))
}

export class RecordingLog extends ScanLogger {
  lines: string[] = []
  override addLog(level: number, ...args: unknown[]): void {
    this.lines.push(args.join(' '))
    super.addLog(level, ...args)
  }
}

/** Renames files below `folder`, all at once: names can be swapped. A file that is in the way of another one is overwritten. */
export function renameAll(folder: string, renames: Record<string, string>): void {
  for (const from of Object.keys(renames)) renameSync(join(folder, from), join(folder, `${from}.tmp`))
  for (const [from, to] of Object.entries(renames)) renameSync(join(folder, `${from}.tmp`), join(folder, to))
}

/** Renames of 01.mp3 and 02.mp3, and 03.mp3 where it is named: the files after them, each with the one it was, and the file each episode of a podcast then has. */
export const RENAMES: Array<{ name: string; renames: Record<string, string>; after: Record<string, string>; episodes: string[] }> = [
  { name: 'one renamed', renames: { '01.mp3': '05.mp3' }, after: { '02.mp3': '02.mp3', '05.mp3': '01.mp3' }, episodes: ['05.mp3', '02.mp3'] },
  { name: 'two renumbered', renames: { '01.mp3': '02.mp3', '02.mp3': '03.mp3' }, after: { '02.mp3': '01.mp3', '03.mp3': '02.mp3' }, episodes: ['02.mp3', '02.mp3'] },
  { name: 'two swapped', renames: { '01.mp3': '02.mp3', '02.mp3': '01.mp3' }, after: { '01.mp3': '02.mp3', '02.mp3': '01.mp3' }, episodes: ['01.mp3', '02.mp3'] },
  { name: 'the first moved over the second', renames: { '01.mp3': '02.mp3' }, after: { '02.mp3': '01.mp3' }, episodes: ['02.mp3', '02.mp3'] },
  { name: 'the second moved over the first', renames: { '02.mp3': '01.mp3' }, after: { '01.mp3': '02.mp3' }, episodes: ['01.mp3', '01.mp3'] },
  { name: 'three renumbered up', renames: { '01.mp3': '02.mp3', '02.mp3': '03.mp3', '03.mp3': '04.mp3' }, after: { '02.mp3': '01.mp3', '03.mp3': '02.mp3', '04.mp3': '03.mp3' }, episodes: ['02.mp3', '02.mp3', '03.mp3'] },
  { name: 'three renumbered down', renames: { '01.mp3': '00.mp3', '02.mp3': '01.mp3', '03.mp3': '02.mp3' }, after: { '00.mp3': '01.mp3', '01.mp3': '02.mp3', '02.mp3': '03.mp3' }, episodes: ['01.mp3', '02.mp3', '02.mp3'] },
  { name: 'three rotated', renames: { '01.mp3': '02.mp3', '02.mp3': '03.mp3', '03.mp3': '01.mp3' }, after: { '01.mp3': '03.mp3', '02.mp3': '01.mp3', '03.mp3': '02.mp3' }, episodes: ['01.mp3', '02.mp3', '03.mp3'] },
  { name: 'two of three swapped', renames: { '01.mp3': '03.mp3', '03.mp3': '01.mp3' }, after: { '01.mp3': '03.mp3', '02.mp3': '02.mp3', '03.mp3': '01.mp3' }, episodes: ['01.mp3', '02.mp3', '03.mp3'] },
  { name: 'three moved down over the first', renames: { '02.mp3': '01.mp3', '03.mp3': '02.mp3' }, after: { '01.mp3': '02.mp3', '02.mp3': '03.mp3' }, episodes: ['01.mp3', '02.mp3', '02.mp3'] }
]

/** An app on a copy of the fixture DB with one more, empty library, and what SC2's library scanner does around the item scanners. */
export async function setup(serverSettings: object = {}, librarySettings: LibrarySettings = {}, mediaType: 'book' | 'podcast' = 'book') {
  const { ports, calls } = recordingPorts()
  const env = Object.fromEntries(['FFMPEG_PATH', 'FFPROBE_PATH'].flatMap((name) => (process.env[name] ? [[name, process.env[name]!]] : [])))
  const { deps } = await makeApp({ ports, env })
  Object.assign(deps.settings.serverSettings, serverSettings)
  const ctx = { ...deps, ports: () => deps.ports, deps: () => deps } as unknown as PortContext
  const sc = createScanContext(ctx)

  const dir = mkdtempSync(join(root, 'library-'))
  const [libraryId, folderId] = [crypto.randomUUID() as string, crypto.randomUUID() as string]
  const now = new Date()
  const settings = { ...defaultLibrarySettings(mediaType), ...librarySettings }
  await deps.db.insert(libraries).values({ id: libraryId, name: 'Scanned', mediaType, settings, createdAt: now, updatedAt: now })
  await deps.db.insert(libraryFolders).values({ id: folderId, path: dir, libraryId, createdAt: now, updatedAt: now })
  await deps.areas.libraries.stats.getFilterData(mediaType, libraryId)

  /** What is on disk, as legacy `LibraryScanner.scanFolder` lists it. */
  const found = async () => {
    const items: LibraryItemScanData[] = []
    for (const [path, files] of Object.entries(groupFileItemsIntoLibraryItemDirs(mediaType, (await recurseFiles(dir)).files, !!settings.audiobooksOnly))) {
      const isFile = (files as unknown) === path
      const data = isFile ? { path: join(dir, path), relPath: path, mediaMetadata: { title: basename(path, '.m4b') } } : getDataFromMediaDir(mediaType, dir, path, false)
      const stats = await getFileTimestampsWithIno(data.path)
      if (!stats) throw new Error('no stats')
      items.push(new LibraryItemScanData({ libraryFolderId: folderId, libraryId, mediaType, ...stats, ...data, isFile, libraryFiles: await buildLibraryFile(isFile ? dir : data.path, isFile ? [path] : files) }))
    }
    return items
  }
  const rowAt = async (relPath: string) => (await deps.db.select().from(libraryItems).where(eq(libraryItems.libraryId, libraryId))).find((item) => item.relPath === relPath)!
  const addItem = (data: LibraryItemScanData, log: RecordingLog) => (mediaType === 'book' ? sc.books.scanNewBookLibraryItem(data, settings, log) : sc.podcasts.scanNewPodcastLibraryItem(data, settings, log))
  const add = async (relPath: string, log = new RecordingLog()) => addItem((await found()).find((data) => data.relPath === relPath)!, log)
  const rescanWith = async (existing: LibraryItemRow, data: LibraryItemScanData, log = new RecordingLog()) => {
    await data.checkLibraryItemData(existing, log)
    return mediaType === 'book' ? sc.books.rescanExistingBookLibraryItem(existing, data, settings, log) : sc.podcasts.rescanExistingPodcastLibraryItem(existing, data, settings, log)
  }
  const rescan = async (relPath: string, log = new RecordingLog()) => {
    const existing = await rowAt(relPath)
    return rescanWith(existing, (await found()).find((item) => item.path === existing.path)!, log)
  }
  const finish = async (log: RecordingLog) => {
    await sc.books.emitAuthorsNumBooksUpdated(libraryId, log)
    if (log.authorsRemovedFromBooks.length) await sc.books.checkAuthorsRemovedFromBooks(libraryId, log)
    if (log.seriesRemovedFromBooks.length) await sc.books.checkSeriesRemovedFromBooks(libraryId, log)
  }
  const events = () => calls.filter((c) => c.method === 'emitter' && SCAN_EVENTS.includes(c.args[0] as string)).map((c) => ({ event: c.args[0] as string, data: c.args[1] }))
  const book = async (relPath: string) => (await deps.libraryItems.getExpandedById((await rowAt(relPath)).id))!.media as BookExpanded
  const put = (path: string, content: string | Buffer) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), content)
  }
  const putMedia = (path: string, name: 'tiny.mp3' | 'tiny-chapters.m4b' = 'tiny.mp3') => {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    copyFileSync(join(MEDIA, name), join(dir, path))
  }
  /** Every row a scan can touch, to compare before and after. */
  const dump = () => ['libraryItems', 'books', 'authors', 'series', 'bookAuthors', 'bookSeries', 'podcasts', 'podcastEpisodes', 'playlists', 'playlistMediaItems', 'mediaProgresses'].map((table) => deps.sqlite.query(`SELECT * FROM ${table} ORDER BY id`).all())
  const metadataDir = (id: string) => join(deps.config.metadataPath, 'items', id)
  return { deps, sc, calls, dir, libraryId, folderId, settings, found, add, rescan, rescanWith, rowAt, finish, events, book, put, putMedia, dump, metadataDir }
}
