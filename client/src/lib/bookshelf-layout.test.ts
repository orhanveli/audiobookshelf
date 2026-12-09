import { describe, expect, test } from 'vitest'
import { computeShelfLayout } from './bookshelf-layout'

// Expected numbers worked out by hand with legacy LazyBookshelf `initSizeData` and its computed props:
// totalEntityCardWidth = cardWidth + 24m, padding 32m below 640 px else 64m, entitiesPerShelf = max(1, floor((w - padding) / total)),
// shelfHeight = cardHeight + (16 + (detail ? 0 : 24))m, shelvesPerPage = ceil(h / shelfHeight) + 2, margin = (w - n * total) / 2.
// Card 120×192: LazyBookCard cover height = `height` 192 × sizeMultiplier, width = 192 / bookCoverAspectRatio 1.6.

describe('computeShelfLayout', () => {
  test('desktop 1440×900, standard view, 120×192 card', () => {
    expect(computeShelfLayout({ bookshelfWidth: 1440, viewportHeight: 900, cardWidth: 120, cardHeight: 192, sizeMultiplier: 1, isDetailView: false })).toEqual({
      totalEntityCardWidth: 144,
      shelfPadding: 64,
      entitiesPerShelf: 9,
      shelfHeight: 232,
      shelvesPerPage: 6,
      booksPerFetch: 54,
      marginLeft: 72
    })
  })

  test('desktop detail view: the same card loses the 24 px divider from the shelf height', () => {
    const standard = computeShelfLayout({ bookshelfWidth: 1440, viewportHeight: 900, cardWidth: 120, cardHeight: 192, sizeMultiplier: 1, isDetailView: false })
    const detail = computeShelfLayout({ bookshelfWidth: 1440, viewportHeight: 900, cardWidth: 120, cardHeight: 192, sizeMultiplier: 1, isDetailView: true })
    expect(standard.shelfHeight - detail.shelfHeight).toBe(24)
    expect(detail).toEqual({ totalEntityCardWidth: 144, shelfPadding: 64, entitiesPerShelf: 9, shelfHeight: 208, shelvesPerPage: 7, booksPerFetch: 63, marginLeft: 72 })
  })

  test('square covers 192×192', () => {
    expect(computeShelfLayout({ bookshelfWidth: 1440, viewportHeight: 900, cardWidth: 192, cardHeight: 192, sizeMultiplier: 1, isDetailView: false })).toEqual({
      totalEntityCardWidth: 216,
      shelfPadding: 64,
      entitiesPerShelf: 6,
      shelfHeight: 232,
      shelvesPerPage: 6,
      booksPerFetch: 36,
      marginLeft: 72
    })
  })

  test('mobile 390×844 uses the 32 px padding', () => {
    expect(computeShelfLayout({ bookshelfWidth: 390, viewportHeight: 844, cardWidth: 120, cardHeight: 192, sizeMultiplier: 1, isDetailView: false })).toEqual({
      totalEntityCardWidth: 144,
      shelfPadding: 32,
      entitiesPerShelf: 2,
      shelfHeight: 232,
      shelvesPerPage: 6,
      booksPerFetch: 12,
      marginLeft: 51
    })
    expect(computeShelfLayout({ bookshelfWidth: 390, viewportHeight: 844, cardWidth: 120, cardHeight: 192, sizeMultiplier: 1, isDetailView: true })).toMatchObject({ shelfHeight: 208, shelvesPerPage: 7, booksPerFetch: 14 })
  })

  test('a resize changes booksPerFetch', () => {
    const wide = computeShelfLayout({ bookshelfWidth: 1440, viewportHeight: 900, cardWidth: 120, cardHeight: 192, sizeMultiplier: 1, isDetailView: false })
    const narrow = computeShelfLayout({ bookshelfWidth: 1000, viewportHeight: 900, cardWidth: 120, cardHeight: 192, sizeMultiplier: 1, isDetailView: false })
    expect(wide.booksPerFetch).toBe(54)
    expect(narrow).toMatchObject({ entitiesPerShelf: 6, booksPerFetch: 36, marginLeft: 68 })
  })

  test('cover size 180 (multiplier 1.5) scales margins and paddings', () => {
    expect(computeShelfLayout({ bookshelfWidth: 1440, viewportHeight: 900, cardWidth: 180, cardHeight: 288, sizeMultiplier: 1.5, isDetailView: false })).toEqual({
      totalEntityCardWidth: 216,
      shelfPadding: 96,
      entitiesPerShelf: 6,
      shelfHeight: 348,
      shelvesPerPage: 5,
      booksPerFetch: 30,
      marginLeft: 72
    })
  })

  test('at least one card per shelf when the card is wider than the shelf', () => {
    expect(computeShelfLayout({ bookshelfWidth: 200, viewportHeight: 500, cardWidth: 384, cardHeight: 192, sizeMultiplier: 1, isDetailView: false })).toMatchObject({ entitiesPerShelf: 1, shelvesPerPage: 5, booksPerFetch: 5 })
  })
})
