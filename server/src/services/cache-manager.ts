import { existsSync } from 'node:fs'
import { mkdir, readdir, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { logger } from '../lib/logger'

/** Legacy `CacheManager` (`managers/CacheManager.js`): the resized cover and image cache under `${METADATA_PATH}/cache`. */
export class CacheManager {
  readonly cachePath: string
  readonly coverCachePath: string
  readonly imageCachePath: string
  readonly itemCachePath: string

  constructor({ metadataPath }: { metadataPath: string }) {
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

  /** `purgeCoverCache` (`:93`): every cached cover of the item. */
  purgeCoverCache(libraryItemId: string): Promise<boolean[]> {
    return this.purgeEntityCache(libraryItemId, this.coverCachePath)
  }

  /** `purgeImageCache` (`:97`): every cached image of the author. */
  purgeImageCache(entityId: string): Promise<boolean[]> {
    return this.purgeEntityCache(entityId, this.imageCachePath)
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
