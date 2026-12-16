import { useLocation } from '@tanstack/react-router'
import { fireEvent } from '@testing-library/react'
import { qk } from '@/api/keys'
import { queryClient } from '@/api/query-client'
import type { ShelfLibraryItem } from '@/api/types/bookshelf'
import type { Library } from '@/api/types/library'
import type { MediaProgress, User } from '@/api/types/user'
import { Constants } from '@/lib/constants'
import { makeLibrary, makeUser, signIn } from './app'

export const LIBRARY_ID = 'library-123'

/** Signs `user` in, caches the library list with `library` and makes it current (card tests). */
export function setupLibrary(opts: { user?: User; library?: Partial<Library>; square?: boolean } = {}) {
  const library = makeLibrary(LIBRARY_ID, { settings: { coverAspectRatio: opts.square === false ? Constants.BookCoverAspectRatio.STANDARD : Constants.BookCoverAspectRatio.SQUARE } as Library['settings'], ...opts.library })
  signIn(opts.user ?? makeUser('root'), LIBRARY_ID)
  queryClient.setQueryData(qk.libraries(), [library])
  return library
}

/** The cypress fixture book (`cypress/tests/components/cards/LazyBookCard.cy.js`). */
export function makeBook(overrides: Omit<Partial<ShelfLibraryItem>, 'media'> & { metadata?: Record<string, unknown>; media?: Record<string, unknown> } = {}): ShelfLibraryItem {
  const { metadata, media, ...rest } = overrides
  return {
    id: '1',
    libraryId: LIBRARY_ID,
    mediaType: 'book',
    updatedAt: 0,
    addedAt: 0,
    media: {
      id: 'book1',
      metadata: { title: 'The Fellowship of the Ring', titleIgnorePrefix: 'Fellowship of the Ring', authorName: 'J. R. R. Tolkien', subtitle: 'The Lord of the Rings, Book 1', ...metadata },
      numTracks: 1,
      coverPath: null,
      ...media
    },
    ...rest
  } as unknown as ShelfLibraryItem
}

export function progress(libraryItemId: string, p: Partial<MediaProgress>): MediaProgress {
  return { id: `p-${libraryItemId}`, userId: 'u', libraryItemId, episodeId: null, mediaItemId: 'm', mediaItemType: 'book', duration: 100, progress: 0, currentTime: 0, isFinished: false, hideFromContinueListening: false, ebookLocation: null, ebookProgress: null, lastUpdate: 0, startedAt: 0, finishedAt: null, ...p }
}

/** Fires the cover `<img>` load with the given natural size (jsdom never loads images). */
export function loadImage(img: HTMLElement, naturalWidth = 400, naturalHeight = 400) {
  Object.defineProperty(img, 'naturalWidth', { value: naturalWidth, configurable: true })
  Object.defineProperty(img, 'naturalHeight', { value: naturalHeight, configurable: true })
  fireEvent.load(img)
}

/** Shows the router's current path and search, for navigation assertions. */
export function LocationProbe() {
  const location = useLocation()
  return <p data-testid="location">{location.href}</p>
}
