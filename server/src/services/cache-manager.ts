import { existsSync } from 'node:fs'
import { mkdir, readdir, rm, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { isUUID } from '../lib/legacy-utils'
import { resizeImage } from '../lib/image-resize'
import { logger } from '../lib/logger'
import type { FfmpegRunner } from '../media/ffmpeg'

/** A status for the route's `sendStatus`, or the cached (or freshly written) file to pipe. */
export type CacheResult = { status: 400 | 404 | 500 } | { path: string; contentType: string }
export interface CacheOptions {
  format?: string
  width?: number | null
  height?: number | null
}

export interface CacheManagerDeps {
  metadataPath: string
  media: FfmpegRunner
  /** `LibraryItem.getCoverPath`. */
  getCoverPath(libraryItemId: string): Promise<string | null>
  /** `Author.findByPk(id).imagePath`; null for an unknown author. */
  getAuthorImagePath(authorId: string): Promise<string | null>
  /** Injected by tests. */
  resize?: typeof resizeImage
}

const isValidCacheDimension = (dimension: unknown) => Number.isSafeInteger(dimension) && (dimension as number) > 0

/** Legacy `CacheManager` (`managers/CacheManager.js`): the resized cover and image cache under `${METADATA_PATH}/cache`. */
export class CacheManager {
  readonly cachePath: string
  readonly coverCachePath: string
  readonly imageCachePath: string
  readonly itemCachePath: string

  constructor(private readonly deps: CacheManagerDeps) {
    const { metadataPath } = deps
    this.cachePath = join(metadataPath, 'cache')
    this.coverCachePath = join(this.cachePath, 'covers')
    this.imageCachePath = join(this.cachePath, 'images')
    this.itemCachePath = join(this.cachePath, 'items')
  }

  /** `ensureCachePaths` (`:25`), run by `init` at startup; a failure stops the server, as legacy throws. */
  async ensureCachePaths(): Promise<void> {
    try {
      for (const dir of [this.cachePath, this.coverCachePath, this.imageCachePath, this.itemCachePath]) await mkdir(dir, { recursive: true })
    } catch (error) {
      logger.error(`[CacheManager] Failed to create cache directories at "${this.cachePath}": ${(error as Error).message}`)
      throw new Error(`[CacheManager] Failed to create cache directories at "${this.cachePath}"`, { cause: error })
    }
  }

  /** `handleCoverCache` (`:43`). */
  handleCoverCache(libraryItemId: string, opts: CacheOptions): Promise<CacheResult> {
    return this.handleCache(libraryItemId, opts, this.coverCachePath, () => this.deps.getCoverPath(libraryItemId))
  }

  /** `handleAuthorCache` (`:157`): the author is looked up only when nothing is cached, as in legacy. */
  handleAuthorCache(authorId: string, opts: CacheOptions): Promise<CacheResult> {
    return this.handleCache(authorId, opts, this.imageCachePath, () => this.deps.getAuthorImagePath(authorId))
  }

  /** Default webp at width 400; the cache file is `<id>_<w>[x<h>].<format>`, written by an ffmpeg resize of the source image. */
  private async handleCache(id: string, opts: CacheOptions, dir: string, sourcePath: () => Promise<string | null>): Promise<CacheResult> {
    const format = opts.format || 'webp'
    const width = opts.width || 400
    const height = opts.height || null
    if (!['webp', 'jpeg', 'png'].includes(format) || !isUUID(id) || !isValidCacheDimension(width) || (height !== null && !isValidCacheDimension(height))) return { status: 400 }
    const contentType = `image/${format}`
    const path = join(dir, `${id}_${width}${height ? `x${height}` : ''}`) + '.' + format
    if (existsSync(path)) return { path, contentType }

    const source = await sourcePath()
    if (!source || !existsSync(source)) return { status: 404 }
    if (!(await (this.deps.resize ?? resizeImage)(source, path, width, height, this.deps.media))) return { status: 500 }
    return { path, contentType }
  }

  /** `purgeCoverCache` (`:93`): every cached cover of the item. */
  async purgeCoverCache(libraryItemId: string): Promise<void> {
    await this.purgeEntityCache(libraryItemId, this.coverCachePath)
  }

  /** `purgeImageCache` (`:97`): every cached image of the author. */
  async purgeImageCache(entityId: string): Promise<void> {
    await this.purgeEntityCache(entityId, this.imageCachePath)
  }

  /** `purgeAll` (`:126`): the whole cache folder, then the folders again. */
  async purgeAll(): Promise<void> {
    logger.info(`[CacheManager] Purging all cache at "${this.cachePath}"`)
    await this.removeDir(this.cachePath)
  }

  /** `purgeItems` (`:137`). */
  async purgeItems(): Promise<void> {
    logger.info(`[CacheManager] Purging items cache at "${this.itemCachePath}"`)
    await this.removeDir(this.itemCachePath)
  }

  /** The covers and author images only. The item cache can hold the one copy of an original: an encode keeps the audio files there. */
  async purgeImages(): Promise<void> {
    logger.info(`[CacheManager] Purging image cache at "${this.coverCachePath}" and "${this.imageCachePath}"`)
    await this.removeDir(this.coverCachePath)
    await this.removeDir(this.imageCachePath)
  }

  private async removeDir(dir: string): Promise<void> {
    if (existsSync(dir)) await rm(dir, { recursive: true, force: true }).catch((error) => logger.error(`[CacheManager] Failed to remove ${{ [this.cachePath]: 'cache', [this.itemCachePath]: 'items cache' }[dir] ?? 'image cache'} dir "${dir}"`, error))
    await this.ensureCachePaths()
  }

  /** `purgeEntityCache` (`:101`): the files whose name starts with the id. Rejects when the folder is gone, as `fs.readdir` does. */
  private async purgeEntityCache(entityId: string, cachePath: string): Promise<boolean[]> {
    if (!entityId || !cachePath) return []
    const files = (await readdir(cachePath)).filter((file) => file.startsWith(entityId))
    return Promise.all(
      files.map((file) => {
        logger.debug(`[CacheManager] Going to purge ${file}`)
        return this.removeCache(join(cachePath, file))
      })
    )
  }

  /** `removeCache` (`:114`). */
  private async removeCache(path: string): Promise<boolean> {
    if (!path || !existsSync(path)) return false
    return unlink(path)
      .then(() => true)
      .catch((err) => {
        logger.error(`[CacheManager] Failed to remove cache "${path}"`, err)
        return false
      })
  }
}
