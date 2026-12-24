import type { AuthorRow } from '../db/schema'
import type { BaseDeps } from '../deps'
import { CacheManager } from '../services/cache-manager'
import { AuthorService } from '../services/items/authors'
import { CoverService, type CoverResult } from '../services/items/covers'
import { ItemDeleteService } from '../services/items/delete'
import { ItemReadService } from '../services/items/read'
import { SeriesService } from '../services/items/series'
import { ItemUpdateService } from '../services/items/update'
import { UploadService } from '../services/items/upload'
import type { LibraryItemExpanded } from '../services/library-items'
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
  /** Legacy `CoverManager` and the `LibraryItemController` cover writes. */
  covers: CoverService
  /** Legacy `AuthorController` (A7's `match` excepted). */
  authors: AuthorService
  /** Legacy `SeriesController`. */
  series: SeriesService
  /** `ApiRouter.handleDeleteLibraryItem` (`:378`). Used by A1. */
  handleDeleteLibraryItem(libraryItemId: string, mediaItemIds: string[], libraryId: string): Promise<void>
  /** `ApiRouter.checkRemoveEmptySeries` (`:419`). Used by A1, A7. */
  checkRemoveEmptySeries(seriesIds: string[]): Promise<void>
  /** `ApiRouter.checkRemoveAuthorsWithNoBooks` (`:477`). Used by A1, A7. */
  checkRemoveAuthorsWithNoBooks(authorIds: string[]): Promise<void>
  /** `CacheManager.purgeCoverCache` (`:93`). Used by A7, A8. */
  purgeCoverCache(libraryItemId: string): Promise<void>
  /** `CacheManager.purgeImageCache` (`:97`). Used by A7, A8. */
  purgeImageCache(authorId: string): Promise<void>
  /**
   * `CoverManager.downloadCoverFromUrlNew(url, item.id, item.isFile ? null : item.path)`; with `forceLibraryItemFolder` (A6's create)
   * `downloadCoverFromUrlNew(url, item.id, item.path, true)`: the item folder even when `storeCoverWithItem` is off.
   * Aborting `signal` ends the download with an error and leaves no file of it.
   */
  uploadCoverFromUrl(item: LibraryItemExpanded, url: string, forceLibraryItemFolder?: boolean, signal?: AbortSignal): Promise<CoverResult>
  /** `AuthorFinder.saveAuthorImage(author.id, url)`, SSRF-guarded: the saved path or the download error text. Used by A7. */
  saveAuthorImage(author: AuthorRow, url: string): Promise<{ path: string } | { error: string }>
}

export function createItemsArea(base: BaseDeps): ItemsArea {
  const cache = new CacheManager({
    metadataPath: base.config.metadataPath,
    media: base.media,
    getCoverPath: (libraryItemId) => base.libraryItems.getCoverPath(libraryItemId),
    // `authorService` is built below; this runs per request
    getAuthorImagePath: async (authorId) => (await authorService.getById(authorId))?.imagePath ?? null
  })
  const covers = new CoverService({ db: base.db, config: base.config, settings: base.settings, cache, ports: base.ports })
  const deleter = new ItemDeleteService({ db: base.db, config: base.config, libraryItems: base.libraryItems, feeds: base.feeds, filterData: base.filterData, cache, ports: base.ports })
  const authorService = new AuthorService({ db: base.db, config: base.config, libraryItems: base.libraryItems, filterData: base.filterData, cache, covers, ports: base.ports })
  return {
    read: new ItemReadService({ db: base.db, libraryItems: base.libraryItems, feeds: base.feeds, shares: base.shares, ports: base.ports }),
    upload: new UploadService({ db: base.db, libraries: base.libraries, libraryItems: base.libraryItems }),
    update: new ItemUpdateService({ db: base.db, libraryItems: base.libraryItems, filterData: base.filterData, deleter, covers, ports: base.ports }),
    deleter,
    cache,
    covers,
    authors: authorService,
    series: new SeriesService({ db: base.db, feeds: base.feeds, ports: base.ports }),
    handleDeleteLibraryItem: (libraryItemId, mediaItemIds, libraryId) => deleter.handleDeleteLibraryItem(libraryItemId, mediaItemIds, libraryId),
    checkRemoveEmptySeries: (seriesIds) => deleter.checkRemoveEmptySeries(seriesIds),
    checkRemoveAuthorsWithNoBooks: (authorIds) => deleter.checkRemoveAuthorsWithNoBooks(authorIds),
    purgeCoverCache: (libraryItemId) => cache.purgeCoverCache(libraryItemId),
    purgeImageCache: (authorId) => cache.purgeImageCache(authorId),
    uploadCoverFromUrl: (item, url, forceLibraryItemFolder, signal) => covers.uploadCoverFromUrl(item, url, forceLibraryItemFolder, signal),
    saveAuthorImage: (author, url) => authorService.saveAuthorImage(author, url),
    // Legacy `CacheManager.init` creates the cache folders at startup.
    init: () => cache.ensureCachePaths()
  }
}
