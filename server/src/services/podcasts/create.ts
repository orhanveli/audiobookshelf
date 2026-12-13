import { count, eq } from 'drizzle-orm'
import { randomUUID } from 'node:crypto'
import { mkdir, stat } from 'node:fs/promises'
import { basename, extname } from 'node:path'
import type { BaseDeps } from '../../deps'
import type { LibraryFileObject } from '../../db/json-types'
import { libraryFolders, libraryItems, podcasts, type LibraryFolderRow } from '../../db/schema'
import { cronValidate } from '../../lib/cron-validate'
import { logger } from '../../lib/logger'
import { sanitize } from '../../lib/sanitize'
import { getTitleIgnorePrefix } from '../../lib/sorting'
import { isSameOrSubPath } from '../../lib/upload-path'
import type { PortResult } from '../../ports'
import type { LibraryItemExpanded } from '../library-items'

type Json = Record<string, any>
export type CreateResult<T> = PortResult<T>
const fail = (status: number, message?: string): CreateResult<never> => ({ ok: false, status, ...(message === undefined ? {} : { message }) })

/**
 * What A2 provides (`deps.areas.items`, request time): legacy `CoverManager.downloadCoverFromUrlNew(url, item.id, item.path, forceLibraryItemFolder)`.
 * Podcast creation passes `true`: the cover always goes into the podcast folder, whatever `storeCoverWithItem` says.
 */
export interface PodcastCoverDownloader {
  uploadCoverFromUrl(item: LibraryItemExpanded, url: string, forceLibraryItemFolder?: boolean): Promise<{ cover?: string; error?: string }>
}

/** Legacy `utils/index.js` `validateUrl`: the normalized URL, or null (logged when the string does not parse). */
export function validateUrl(rawUrl: unknown): string | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null
  try {
    return new URL(rawUrl).toString()
  } catch (error) {
    logger.error(`Invalid URL "${rawUrl}"`, error)
    return null
  }
}

/** Legacy `fileUtils.getFileTimestampsWithIno`: the stat with a bigint inode as a string, or null (logged). */
async function getFileTimestampsWithIno(path: string) {
  try {
    const s = await stat(path, { bigint: true })
    return { size: Number(s.size), mtimeMs: Number(s.mtimeMs), ctimeMs: Number(s.ctimeMs), birthtimeMs: Number(s.birthtimeMs), ino: String(s.ino) }
  } catch (error) {
    logger.error(`[fileUtils] Failed to getFileTimestampsWithIno for path "${path}"`, error)
    return null
  }
}

/** Legacy `Podcast.createFromRequest` values (`payload` is the request's `media`; its metadata numbers are turned into strings in place, as legacy). */
function podcastValues(payload: Json, podcastEpisodeSchedule: string, prefixes: string[]) {
  const metadata = payload.metadata as Json
  // Read before the number-to-string pass below, as legacy: a numeric title is null
  const title = typeof metadata.title === 'string' ? metadata.title : null
  // cron expression validated by the caller
  const autoDownloadSchedule = typeof payload.autoDownloadSchedule === 'string' ? payload.autoDownloadSchedule : null
  const genres = Array.isArray(metadata.genres) && metadata.genres.every((g: unknown) => typeof g === 'string' && g.length) ? metadata.genres : []
  const tags = Array.isArray(payload.tags) && payload.tags.every((t: unknown) => typeof t === 'string' && t.length) ? payload.tags : []

  for (const key of ['title', 'author', 'releaseDate', 'feedUrl', 'imageUrl', 'description', 'itunesPageUrl', 'itunesId', 'itunesArtistId', 'language', 'type']) {
    if (typeof metadata[key] === 'number') metadata[key] = String(metadata[key])
  }
  const str = (value: unknown) => (typeof value === 'string' ? value : null)
  const rawDescription = str(metadata.description)

  return {
    title,
    titleIgnorePrefix: getTitleIgnorePrefix(title, prefixes),
    author: str(metadata.author),
    releaseDate: str(metadata.releaseDate),
    feedURL: str(metadata.feedUrl),
    imageURL: str(metadata.imageUrl),
    description: rawDescription ? sanitize(rawDescription) : null,
    itunesPageURL: str(metadata.itunesPageUrl),
    itunesId: str(metadata.itunesId),
    itunesArtistId: str(metadata.itunesArtistId),
    language: str(metadata.language),
    podcastType: str(metadata.type),
    explicit: !!metadata.explicit,
    autoDownloadEpisodes: !!payload.autoDownloadEpisodes,
    autoDownloadSchedule: autoDownloadSchedule || podcastEpisodeSchedule,
    lastEpisodeCheck: new Date(),
    maxEpisodesToKeep: 0,
    maxNewEpisodesToDownload: 3,
    tags: tags as string[],
    genres: genres as string[]
  }
}

/** Legacy `PodcastController` creation (`create`) and the folder lookup of `bulkCreatePodcastsFromOpmlFeedUrls`. */
export class PodcastCreateService {
  constructor(private readonly deps: Pick<BaseDeps, 'db' | 'libraries' | 'libraryItems' | 'settings' | 'ports'>) {}

  /**
   * `POST /podcasts` after the admin check: validation in legacy's order, the folder, the podcast and library item rows in one
   * transaction, then the cover (A2's downloader) and `item_added`. The caller sends the expanded item and then, when the podcast
   * downloads episodes automatically, turns on its cron (`checkUpdatePodcastCron`), as legacy does after answering.
   */
  async create(payload: Json, covers: PodcastCoverDownloader): Promise<CreateResult<LibraryItemExpanded>> {
    if (!payload.media || !payload.media.metadata) return fail(400, 'Invalid request body. "media" and "media.metadata" are required')

    if (payload.media.autoDownloadSchedule && !cronValidate(payload.media.autoDownloadSchedule)) {
      logger.error(`[PodcastController] Invalid auto download schedule cron expression "${payload.media.autoDownloadSchedule}"`)
      return fail(400, 'Invalid auto download schedule cron expression')
    }

    // Only a string id is looked up; legacy's `findByPk` throws on an array, object or boolean and its process exits (P2-R26, porting/podcasts.md)
    const library = typeof payload.libraryId === 'string' ? await this.deps.libraries.findByIdWithFolders(payload.libraryId) : null
    if (!library) {
      logger.error(`[PodcastController] Create: Library not found "${payload.libraryId}"`)
      return fail(404, 'Library not found')
    }

    const folder = library.folders.find((fold) => fold.id === payload.folderId)
    if (!folder) {
      logger.error(`[PodcastController] Create: Folder not found "${payload.folderId}"`)
      return fail(404, 'Folder not found')
    }

    if (typeof payload.path !== 'string' || !payload.path.trim()) return fail(400, 'Invalid request body. "path" must be a non-empty string')

    // Legacy's `filePathToPOSIX` changes nothing off Windows
    const libraryFolderPath = folder.path!
    const podcastPath: string = payload.path
    if (!isSameOrSubPath(libraryFolderPath, podcastPath)) {
      logger.error(`[PodcastController] Create: Podcast path is outside library folder "${libraryFolderPath}": "${podcastPath}"`)
      return fail(400, 'Podcast path must be inside the selected library folder')
    }

    const existing = (await this.deps.db.select({ n: count() }).from(libraryItems).where(eq(libraryItems.path, podcastPath)))[0]!.n > 0
    if (existing) {
      logger.error(`[PodcastController] Podcast already exists at path "${podcastPath}"`)
      return fail(400, 'Podcast already exists')
    }

    try {
      await mkdir(podcastPath, { recursive: true })
    } catch (error) {
      logger.error(`[PodcastController] Failed to ensure podcast dir "${podcastPath}"`, error)
      return fail(400, 'Invalid podcast path')
    }

    const folderStats = await getFileTimestampsWithIno(podcastPath)
    let relPath = podcastPath.replace(libraryFolderPath, '')
    if (relPath.startsWith('/')) relPath = relPath.slice(1)

    const { serverSettings } = this.deps.settings
    const libraryItemId = randomUUID()
    try {
      this.deps.db.transaction(
        (tx) => {
          const podcastId = randomUUID()
          const values = podcastValues(payload.media, serverSettings.podcastEpisodeSchedule, serverSettings.sortingPrefixes)
          let now = new Date()
          tx.insert(podcasts).values({ id: podcastId, ...values, createdAt: now, updatedAt: now }).run()
          now = new Date()
          tx.insert(libraryItems)
            .values({
              id: libraryItemId,
              ino: folderStats?.ino ?? null,
              path: podcastPath,
              relPath,
              mediaId: podcastId,
              mediaType: 'podcast',
              isFile: false,
              isMissing: false,
              isInvalid: false,
              mtime: new Date(folderStats?.mtimeMs || 0),
              ctime: new Date(folderStats?.ctimeMs || 0),
              birthtime: new Date(folderStats?.birthtimeMs || 0),
              size: 0,
              libraryFiles: [],
              extraData: {},
              libraryId: library.id,
              libraryFolderId: folder.id,
              title: values.title,
              titleIgnorePrefix: values.titleIgnorePrefix,
              createdAt: now,
              updatedAt: now
            })
            .run()
        },
        { behavior: 'immediate' }
      )
    } catch (error) {
      logger.error(`[PodcastController] Failed to create podcast: ${error}`)
      return fail(500, 'Failed to create podcast')
    }

    // Legacy answers (and emits) the instance it just created, on which `lastScanVersion` was never set: `scanVersion` is left out of its JSON
    const item: LibraryItemExpanded = { ...(await this.deps.libraryItems.getExpandedById(libraryItemId))!, lastScanVersion: undefined as unknown as null }

    // Download and save cover image
    const imageUrl = payload.media.metadata.imageUrl
    if (typeof imageUrl === 'string' && imageUrl.startsWith('http')) {
      // Podcast cover will always go into library item folder
      const coverResponse = await covers.uploadCoverFromUrl(item, imageUrl, true)
      if (coverResponse.error) {
        logger.error(`[PodcastController] Download cover error from "${imageUrl}": ${coverResponse.error}`)
      } else if (coverResponse.cover) {
        await this.addCoverFile(item, coverResponse.cover)
      }
    }

    this.deps.ports.realtime.libraryItemEmitter('item_added', item)
    return { ok: true, value: item }
  }

  /** The cover file as a library file of the item, and the podcast's `coverPath` (two saves, as legacy). */
  private async addCoverFile(item: LibraryItemExpanded, cover: string): Promise<void> {
    const coverImageFileStats = await getFileTimestampsWithIno(cover)
    if (!coverImageFileStats) {
      logger.error(`[PodcastController] Failed to get cover image stats for "${cover}"`)
      return
    }
    // Key order as legacy's object literal: it is stored as JSON text
    const newLibraryFile = {
      ino: coverImageFileStats.ino,
      fileType: 'image',
      addedAt: Date.now(),
      updatedAt: Date.now(),
      metadata: {
        filename: basename(cover),
        ext: extname(cover).slice(1),
        path: cover,
        relPath: basename(cover),
        size: coverImageFileStats.size,
        mtimeMs: coverImageFileStats.mtimeMs || 0,
        ctimeMs: coverImageFileStats.ctimeMs || 0,
        birthtimeMs: coverImageFileStats.birthtimeMs || 0
      }
    } as LibraryFileObject
    item.libraryFiles = [...(item.libraryFiles ?? []), newLibraryFile]
    item.updatedAt = new Date()
    await this.deps.db.update(libraryItems).set({ libraryFiles: item.libraryFiles, updatedAt: item.updatedAt }).where(eq(libraryItems.id, item.id))

    item.media.coverPath = cover
    item.media.updatedAt = new Date()
    await this.deps.db.update(podcasts).set({ coverPath: cover, updatedAt: item.media.updatedAt }).where(eq(podcasts.id, item.media.id))
  }

  /**
   * `bulkCreatePodcastsFromOpmlFeedUrls`' folder: `libraryFolderModel.findByPk(folderId)`, which must belong to `libraryId`.
   * A non-string `folderId` finds nothing; legacy's `findByPk` throws on an array, object or boolean and its process exits (P2-R26).
   */
  async findFolder(folderId: unknown, libraryId: unknown): Promise<LibraryFolderRow | null> {
    if (typeof folderId !== 'string') return null
    const folder = (await this.deps.db.select().from(libraryFolders).where(eq(libraryFolders.id, folderId)).limit(1))[0]
    return folder && folder.libraryId === libraryId ? folder : null
  }
}
