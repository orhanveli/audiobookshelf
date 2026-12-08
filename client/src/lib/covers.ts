import type { LibraryItem } from '@/api/types/library-item'
import { routerBasePath } from '@/config'

// Ports of the legacy `globals` cover getters.

export const placeholderCoverSrc = `${routerBasePath}/book_placeholder.jpg`

type CoverItem = Pick<LibraryItem, 'id' | 'updatedAt' | 'libraryItemId'> & { media?: { coverPath?: string | null } | null }

export function getLibraryItemCoverSrc(item: CoverItem | null | undefined, placeholder: string | null = null, raw = false): string {
  if (!placeholder) placeholder = placeholderCoverSrc
  if (!item) return placeholder
  const coverPath = item.media?.coverPath
  if (!coverPath || coverPath === placeholder) return placeholder

  // Absolute URL covers (should no longer be used)
  if (coverPath.startsWith('http:') || coverPath.startsWith('https:')) return coverPath

  const lastUpdate = item.updatedAt || Date.now()
  const libraryItemId = item.libraryItemId || item.id // media-progress covers on /users/:id carry libraryItemId
  return `${routerBasePath}/api/items/${libraryItemId}/cover?ts=${lastUpdate}${raw ? '&raw=1' : ''}`
}

export function getLibraryItemCoverSrcById(libraryItemId: string | null | undefined, timestamp: number | null = null, raw = false): string {
  if (!libraryItemId) return placeholderCoverSrc
  return `${routerBasePath}/api/items/${libraryItemId}/cover?${raw ? '&raw=1' : ''}${timestamp ? `&ts=${timestamp}` : ''}`
}
