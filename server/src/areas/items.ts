import type { BaseDeps } from '../deps'
import { ItemReadService } from '../services/items/read'
import { UploadService } from '../services/items/upload'
import type { AreaBag } from '.'

/** A2 items (items, files, covers, authors, series, cache, upload): the services built for this area, reached as `deps.areas.<area>` (owned by the area's worker). */
export interface ItemsArea extends AreaBag {
  /** Legacy `LibraryItemController.findOne` / `batchGet`. */
  read: ItemReadService
  /** Legacy `MiscController.handleUpload`. */
  upload: UploadService
}

export function createItemsArea(base: BaseDeps): ItemsArea {
  return {
    read: new ItemReadService({ db: base.db, libraryItems: base.libraryItems, feeds: base.feeds, shares: base.shares, ports: base.ports }),
    upload: new UploadService({ db: base.db, libraries: base.libraries, libraryItems: base.libraryItems })
  }
}
