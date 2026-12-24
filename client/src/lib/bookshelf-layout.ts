export interface ShelfLayoutInput {
  /** `#bookshelf` clientWidth. */
  bookshelfWidth: number
  /** `#bookshelf` clientHeight. */
  viewportHeight: number
  /** Measured card border box. */
  cardWidth: number
  cardHeight: number
  sizeMultiplier: number
  isDetailView: boolean
}

export interface ShelfLayout {
  totalEntityCardWidth: number
  shelfPadding: number
  entitiesPerShelf: number
  shelfHeight: number
  shelvesPerPage: number
  booksPerFetch: number
  marginLeft: number
}

/** Legacy `LazyBookshelf` `initSizeData` and the computed sizes it reads. */
export function computeShelfLayout(i: ShelfLayoutInput): ShelfLayout {
  const m = i.sizeMultiplier
  // Card width plus its margin
  const totalEntityCardWidth = i.cardWidth + 24 * m
  const shelfPadding = i.bookshelfWidth < 640 ? 32 * m : 64 * m
  const entitiesPerShelf = Math.max(1, Math.floor((i.bookshelfWidth - shelfPadding) / totalEntityCardWidth))
  // 16 px shelf padding plus the 24 px (h-6) divider, which the detail view does not draw
  const shelfHeight = i.cardHeight + (16 + (i.isDetailView ? 0 : 24)) * m
  const shelvesPerPage = Math.ceil(i.viewportHeight / shelfHeight) + 2
  return {
    totalEntityCardWidth,
    shelfPadding,
    entitiesPerShelf,
    shelfHeight,
    shelvesPerPage,
    booksPerFetch: entitiesPerShelf * shelvesPerPage,
    marginLeft: (i.bookshelfWidth - entitiesPerShelf * totalEntityCardWidth) / 2
  }
}

/** Legacy `getVisibleIndices`: the entity index range a scroll position shows. */
export function getVisibleIndices(scrollTop: number, viewportHeight: number, shelfHeight: number, entitiesPerShelf: number, totalShelves: number, totalEntities: number): { firstEntityIndex: number; lastEntityIndex: number } {
  const firstShelfIndex = Math.floor(scrollTop / shelfHeight)
  const lastShelfIndex = Math.min(Math.ceil((scrollTop + viewportHeight) / shelfHeight), totalShelves - 1)
  return {
    firstEntityIndex: firstShelfIndex * entitiesPerShelf,
    lastEntityIndex: Math.min(lastShelfIndex * entitiesPerShelf + entitiesPerShelf, totalEntities)
  }
}
