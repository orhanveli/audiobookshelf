import { existsSync } from 'node:fs'
import { mkdir, open, readdir, rename, rm, stat, unlink } from 'node:fs/promises'
import { basename, extname, join, posix } from 'node:path'
import { eq } from 'drizzle-orm'
import type { AppConfig } from '../../config'
import type { Db } from '../../db'
import { books, libraryItems, podcasts, type UserRow } from '../../db/schema'
import { copyFileOver, moveFile } from '../../lib/file-ops'
import { SUPPORTED_IMAGE_TYPES } from '../../lib/file-types'
import type { UploadedFile } from '../../lib/http-types'
import { canUpload } from '../../auth/item-access'
import imageType from '../../lib/image-type.cjs'
import { logger } from '../../lib/logger'
import { removePartials, withPartial } from '../../lib/partial-files'
import { safeFetchOk, type SafeFetchHooks } from '../../lib/safe-fetch'
import { untilAborted } from '../../lib/until-aborted'
import type { Plan3Ports } from '../../ports'
import type { CacheManager } from '../cache-manager'
import { isPodcastMedia, type LibraryItemExpanded } from '../library-items'
import type { SettingsService } from '../settings'

export interface CoverDeps {
  db: Db
  config: Pick<AppConfig, 'metadataPath' | 'ssrf'>
  settings: Pick<SettingsService, 'serverSettings'>
  cache: Pick<CacheManager, 'purgeCoverCache'>
  ports: Pick<Plan3Ports, 'realtime'>
  /** Test seam: `safeFetch`'s DNS and HTTP stand-ins. */
  fetchHooks?: SafeFetchHooks
}

/** `CoverManager` results: the cover path, or the error text legacy sends. */
export type CoverResult = { cover: string; updated?: boolean } | { error: string }
/** How a cover route answers: `sendStatus`, `res.status(n).send(text)` (text/html), or JSON. */
export type CoverResponse = { kind: 'status'; status: 200 | 403 } | { kind: 'html'; status: 400 | 500; message: string } | { kind: 'json'; body: unknown } | { kind: 'crash' }

const SUPPORTED = SUPPORTED_IMAGE_TYPES.join(',')
const USER_AGENT = 'audiobookshelf (+https://audiobookshelf.org)'

/** Legacy `CoverManager` (`managers/CoverManager.js`) and the `LibraryItemController` cover writes (`:295-394`). */
export class CoverService {
  constructor(private readonly deps: CoverDeps) {}

  /** `getCoverDirectory`: the item folder with `storeCoverWithItem` (folders only), else `<METADATA>/items/<id>`. */
  coverDirectory(item: Pick<LibraryItemExpanded, 'id' | 'path' | 'isFile'>): string {
    if (this.deps.settings.serverSettings.storeCoverWithItem && !item.isFile) return item.path!
    return posix.join(this.deps.config.metadataPath, 'items', item.id)
  }

  /** `removeFile`. */
  private async removeFile(path: string): Promise<void> {
    if (!existsSync(path)) logger.warn(`[CoverManager] Attempting to remove file that does not exist ${path}`)
    else await unlink(path)
  }

  /** `removeOldCovers`: every `cover.<image ext>` but the new one's extension. */
  private async removeOldCovers(dir: string, newCoverExt: string): Promise<void> {
    for (const file of await readdir(dir)) {
      const ext = extname(file).toLowerCase()
      if (basename(file, ext).toLowerCase() === 'cover' && ext !== newCoverExt && ['.jpeg', '.jpg', '.png', '.webp', '.jiff'].includes(ext)) {
        const path = join(dir, file)
        logger.debug(`[CoverManager] Removing old cover from metadata "${path}"`)
        await this.removeFile(path)
      }
    }
  }

  /** `checkFileIsValidImage`: the first 12 bytes through legacy's image-type detector. */
  async checkFileIsValidImage(path: string, removeOnInvalid = false): Promise<{ ext: string } | { error: string }> {
    const handle = await open(path, 'r')
    let buffer: Uint8Array
    try {
      const { bytesRead, buffer: chunk } = await handle.read(new Uint8Array(12), 0, 12, 0)
      buffer = chunk.subarray(0, bytesRead)
    } finally {
      await handle.close()
    }
    const type = imageType(buffer)
    if (!type || !SUPPORTED_IMAGE_TYPES.includes(type.ext)) {
      if (removeOnInvalid) await this.removeFile(path)
      return { error: type ? `Invalid image type ${type.ext} (Supported: ${SUPPORTED})` : 'Invalid image' }
    }
    return type
  }

  /** `uploadCover`: the extension comes from the file name only; the file is moved to `cover<ext>`. */
  async uploadCover(item: LibraryItemExpanded, file: UploadedFile): Promise<CoverResult> {
    const ext = extname(file.name.toLowerCase())
    if (!ext || !SUPPORTED_IMAGE_TYPES.includes(ext.slice(1))) return { error: `Invalid image type ${ext} (Supported: ${SUPPORTED})` }
    const dir = this.coverDirectory(item)
    await mkdir(dir, { recursive: true })
    await removePartials(dir)
    const coverPath = posix.join(dir, `cover${ext}`)
    try {
      await withPartial(dir, async (partial) => {
        await file.mv(partial)
        await moveFile(partial, coverPath)
      })
    } catch (error) {
      logger.error('[CoverManager] Failed to move cover file', coverPath, error)
      return { error: 'Failed to move cover into destination' }
    }
    await this.removeOldCovers(dir, ext)
    await this.deps.cache.purgeCoverCache(item.id)
    logger.info(`[CoverManager] Uploaded libraryItem cover "${coverPath}" for "${item.media.title}"`)
    return { cover: coverPath }
  }

  /** `validateCoverPath`: the path must be one of the item's library files (exact match); a copy goes into the cover folder. */
  async validateCoverPath(coverPath: string, item: LibraryItemExpanded): Promise<CoverResult> {
    if (!coverPath || coverPath.startsWith('http:') || coverPath.startsWith('https:')) {
      logger.error(`[CoverManager] validate cover path invalid http url "${coverPath}"`)
      return { error: 'Invalid cover path' }
    }
    if (!item.libraryFiles?.some((lf) => lf.metadata?.path === coverPath)) {
      logger.error(`[CoverManager] validate cover path is not a library item file "${coverPath}"`)
      return { error: 'Invalid cover path' }
    }
    if (item.media.coverPath == coverPath) {
      logger.debug(`[CoverManager] validate cover path already set "${coverPath}"`)
      return { cover: coverPath, updated: false }
    }
    if (!existsSync(coverPath)) {
      logger.error(`[CoverManager] validate cover path does not exist "${coverPath}"`)
      return { error: 'Cover path does not exist' }
    }
    if (
      !(await stat(coverPath).then(
        (s) => s.isFile(),
        () => false
      ))
    ) {
      logger.error(`[CoverManager] validate cover path is not a file "${coverPath}"`)
      return { error: 'Cover path is not a file' }
    }
    const type = await this.checkFileIsValidImage(coverPath, false)
    if ('error' in type) return type

    const dir = this.coverDirectory(item)
    if (!coverPath.startsWith(dir)) {
      await mkdir(dir, { recursive: true })
      const newCoverPath = posix.join(dir, `cover.${type.ext}`)
      logger.debug(`[CoverManager] validate cover path copy cover from "${coverPath}" to "${newCoverPath}"`)
      try {
        await copyFileOver(coverPath, newCoverPath)
      } catch (error) {
        logger.error(`[CoverManager] validate cover path failed to copy cover`, error)
        return { error: 'Failed to copy cover to dir' }
      }
      await this.removeOldCovers(dir, '.' + type.ext)
      logger.debug(`[CoverManager] cover copy success`)
      coverPath = newCoverPath
    }
    await this.deps.cache.purgeCoverCache(item.id)
    return { cover: coverPath, updated: true }
  }

  /**
   * `downloadCoverFromUrlNew`: `<dir>/.cover` (legacy `cover`, which a scan would list) from the url (`downloadImageFile`), checked, then renamed to `cover.<ext>`. `<dir>` is the
   * item folder with `storeCoverWithItem` or `forceLibraryItemFolder` (and a path), else `<METADATA>/items/<id>`.
   */
  async downloadCoverFromUrlNew(url: string, libraryItemId: string, libraryItemPath: string | null, forceLibraryItemFolder = false, signal?: AbortSignal): Promise<CoverResult> {
    try {
      const dir = (this.deps.settings.serverSettings.storeCoverWithItem || forceLibraryItemFolder) && libraryItemPath ? libraryItemPath : posix.join(this.deps.config.metadataPath, 'items', libraryItemId)
      await mkdir(dir, { recursive: true })
      const tempPath = posix.join(dir, '.cover')
      try {
        await this.downloadImageFile(url, tempPath, signal)
      } catch (error) {
        if (!signal?.aborted) {
          logger.error(`[CoverManager] Download image file failed for "${url}"`, error)
          await rm(tempPath, { force: true })
        }
        return { error: 'Failed to download image from url' }
      }
      const type = await this.checkFileIsValidImage(tempPath, true)
      if ('error' in type) return type
      const coverPath = posix.join(dir, `cover.${type.ext}`)
      await rename(tempPath, coverPath)
      await this.removeOldCovers(dir, '.' + type.ext)
      await this.deps.cache.purgeCoverCache(libraryItemId)
      logger.info(`[CoverManager] Downloaded libraryItem cover "${coverPath}" from url "${url}"`)
      return { cover: coverPath }
    } catch (error) {
      logger.error(`[CoverManager] Fetch cover image from url "${url}" failed`, error)
      return { error: 'Failed to fetch image from url' }
    }
  }

  /**
   * `fileUtils.downloadImageFile`: `safeFetchOk` (axios' non-2xx rejection, P2-R40 protocol text); the content type must be `image/*`
   * but not svg. Without a content type (upstream #4805) the bytes decide. Written to `<path>.download`, a name that scans ignore, so
   * what is at `path` is replaced only by a whole image. Also used by
   * `AuthorService.saveAuthorImage`, which does not check the bytes itself.
   * A failure or an abort of `signal` rejects and removes what was written.
   */
  async downloadImageFile(url: string, path: string, signal?: AbortSignal): Promise<void> {
    logger.debug(`[fileUtils] Downloading file to ${path}`)
    const request = safeFetchOk(url, { timeoutMs: 30000, headers: { 'User-Agent': USER_AGENT }, signal }, this.deps.config.ssrf, this.deps.fetchHooks)
    const response = signal ? await untilAborted(request, signal) : await request // a DNS lookup cannot be aborted
    if (!response) throw signal!.reason
    const contentType = response.headers.get('content-type')
    if (contentType && (!contentType.startsWith('image/') || contentType === 'image/svg+xml')) {
      await response.body?.cancel()
      throw new Error(`Invalid content type "${contentType}"`)
    }
    const target = `${path}.download`
    try {
      await Bun.write(target, response)
      signal?.throwIfAborted()
      if (!contentType && 'error' in (await this.checkFileIsValidImage(target))) throw new Error('Invalid content type ""')
      await rename(target, path)
    } catch (error) {
      await rm(target, { force: true })
      throw error
    }
  }

  /**
   * Used by A2's `PATCH /items/:id/media` and by other areas: `downloadCoverFromUrlNew(url, id, isFile ? null : path)`. With
   * `forceLibraryItemFolder` (A6's podcast create, legacy `downloadCoverFromUrlNew(url, id, path, true)`) the item folder is used
   * whatever `storeCoverWithItem` says.
   */
  uploadCoverFromUrl(item: Pick<LibraryItemExpanded, 'id' | 'path' | 'isFile'>, url: string, forceLibraryItemFolder = false, signal?: AbortSignal): Promise<CoverResult> {
    if (forceLibraryItemFolder) return this.downloadCoverFromUrlNew(url, item.id, item.path, true, signal)
    return this.downloadCoverFromUrlNew(url, item.id, item.isFile ? null : item.path, false, signal)
  }

  /**
   * `LibraryItemController.uploadCover(req, res, updateAndReturnJson)` (`:295`). With `updateAndReturnJson` false (`PATCH /media`) a
   * success answers null and the caller goes on; the item's `coverPath` is changed in memory as Sequelize's instance is.
   */
  async uploadCoverRequest(user: UserRow, item: LibraryItemExpanded, body: Record<string, any>, file: UploadedFile | undefined, updateAndReturnJson: boolean): Promise<CoverResponse | null> {
    if (!canUpload(user)) {
      logger.warn(`User "${user.username}" attempted to upload a cover without permission`)
      return { kind: 'status', status: 403 }
    }
    let result: CoverResult
    if (body?.url) {
      logger.debug(`[LibraryItemController] Requesting download cover from url "${body.url}"`)
      result = await this.uploadCoverFromUrl(item, body.url)
    } else if (file) {
      logger.debug(`[LibraryItemController] Handling uploaded cover`)
      result = await this.uploadCover(item, file)
    } else {
      return { kind: 'html', status: 400, message: 'Invalid request no file or url' }
    }
    if ('error' in result) return { kind: 'html', status: 400, message: result.error }
    if (!result.cover) return { kind: 'html', status: 500, message: 'Unknown error occurred' }

    await this.saveCoverPath(item, result.cover)
    if (!updateAndReturnJson) return null
    await this.touchItem(item)
    this.deps.ports.realtime.libraryItemEmitter('item_updated', item)
    return { kind: 'json', body: { success: true, cover: result.cover } }
  }

  /** `updateCover` (`:344`). */
  async updateCover(item: LibraryItemExpanded, body: Record<string, any>): Promise<CoverResponse> {
    if (!body?.cover) return { kind: 'html', status: 400, message: 'Invalid request no cover path' }
    // `validateCoverPath` calls `coverPath.startsWith`: a number, `true`, array or object throws and legacy's process exits (porting/items.md)
    if (typeof body.cover !== 'string') return { kind: 'crash' }
    const result = await this.validateCoverPath(body.cover, item)
    if ('error' in result) return { kind: 'html', status: 500, message: result.error }
    if (result.updated) {
      await this.saveCoverPath(item, result.cover)
      await this.touchItem(item)
      this.deps.ports.realtime.libraryItemEmitter('item_updated', item)
    }
    return { kind: 'json', body: { success: true, cover: result.cover } }
  }

  /** `removeCover` (`:377`). */
  async removeCover(item: LibraryItemExpanded): Promise<CoverResponse> {
    if (item.media.coverPath) {
      await this.saveCoverPath(item, null)
      await this.touchItem(item)
      await this.deps.cache.purgeCoverCache(item.id)
      this.deps.ports.realtime.libraryItemEmitter('item_updated', item)
    }
    return { kind: 'status', status: 200 }
  }

  /** `media.coverPath = x; media.changed('coverPath', true); await media.save()`: always written, with the media's `updatedAt`. */
  private async saveCoverPath(item: LibraryItemExpanded, coverPath: string | null): Promise<void> {
    const media = item.media
    const table = isPodcastMedia(media) ? podcasts : books
    media.coverPath = coverPath
    media.updatedAt = new Date()
    await this.deps.db.update(table).set({ coverPath, updatedAt: media.updatedAt }).where(eq(table.id, media.id))
  }

  /** `libraryItem.changed('updatedAt', true); await libraryItem.save()`. */
  private async touchItem(item: LibraryItemExpanded): Promise<void> {
    item.updatedAt = new Date()
    await this.deps.db.update(libraryItems).set({ updatedAt: item.updatedAt }).where(eq(libraryItems.id, item.id))
  }
}
