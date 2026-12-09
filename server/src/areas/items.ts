import type { BaseDeps } from '../deps'
import { CacheManager } from '../services/cache-manager'
import { ItemDeleteService } from '../services/items/delete'
import { ItemReadService } from '../services/items/read'
import { ItemUpdateService } from '../services/items/update'
import { UploadService } from '../services/items/upload'
import type { AreaBag } from '.'

/** A2 items (items, files, covers, authors, series, cache, upload): the services built for this area, reached as `deps.areas.<area>` (owned by the area's worker). */
export interface ItemsArea extends AreaBag {
  /** Legacy `LibraryItemController.findOne` / `batchGet`. */
  read: ItemReadService
  /** Legacy `MiscController.handleUpload`. */
  upload: UploadService
  /** Legacy `LibraryItemController` media, track, chapter and ebook-status writes. */
  update: ItemUpdateService
  /** Legacy `LibraryItemController.delete` / `batchDelete` / `deleteLibraryFile` and the `ApiRouter` deletion helpers. */
  deleter: ItemDeleteService
  /** Legacy `CacheManager`. */
  cache: CacheManager
  /** `ApiRouter.handleDeleteLibraryItem` (`:378`). Used by A1. */
  handleDeleteLibraryItem(libraryItemId: string, mediaItemIds: string[], libraryId: string): Promise<void>
  /** `ApiRouter.checkRemoveEmptySeries` (`:419`). Used by A1, A7. */
  checkRemoveEmptySeries(seriesIds: string[]): Promise<void>
  /** `ApiRouter.checkRemoveAuthorsWithNoBooks` (`:477`). Used by A1, A7. */
  checkRemoveAuthorsWithNoBooks(authorIds: string[]): Promise<void>
  /** `CacheManager.purgeCoverCache` (`:93`). Used by A7, A8. */
  purgeCoverCache(libraryItemId: string): Promise<unknown>
  /** `CacheManager.purgeImageCache` (`:97`). Used by A7, A8. */
  purgeImageCache(authorId: string): Promise<unknown>
}

export function createItemsArea(base: BaseDeps): ItemsArea {
  const cache = new CacheManager({ metadataPath: base.config.metadataPath })
  const deleter = new ItemDeleteService({ db: base.db, config: base.config, libraryItems: base.libraryItems, feeds: base.feeds, filterData: base.filterData, cache, ports: base.ports })
  return {
    read: new ItemReadService({ db: base.db, libraryItems: base.libraryItems, feeds: base.feeds, shares: base.shares, ports: base.ports }),
    upload: new UploadService({ db: base.db, libraries: base.libraries, libraryItems: base.libraryItems }),
    update: new ItemUpdateService({ db: base.db, libraryItems: base.libraryItems, filterData: base.filterData, deleter, ports: base.ports }),
    deleter,
    cache,
    handleDeleteLibraryItem: (libraryItemId, mediaItemIds, libraryId) => deleter.handleDeleteLibraryItem(libraryItemId, mediaItemIds, libraryId),
    checkRemoveEmptySeries: (seriesIds) => deleter.checkRemoveEmptySeries(seriesIds),
    checkRemoveAuthorsWithNoBooks: (authorIds) => deleter.checkRemoveAuthorsWithNoBooks(authorIds),
    purgeCoverCache: (libraryItemId) => cache.purgeCoverCache(libraryItemId),
    purgeImageCache: (authorId) => cache.purgeImageCache(authorId),
    // Legacy `CacheManager.init` creates the cache folders at startup.
    init: () => cache.ensureCachePaths()
  }
}
