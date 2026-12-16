import type { AudioBookmark, MediaProgress, User } from '@/api/types/user'

// Ports of the legacy `store/user.js` getters; each takes the user so it works in and out of React.

export type UserPermission = 'update' | 'delete' | 'download' | 'upload' | 'accessAllLibraries' | 'accessExplicitContent'

export function isRoot(u: User | null | undefined): boolean {
  return u?.type === 'root'
}

export function isAdminOrUp(u: User | null | undefined): boolean {
  return u?.type === 'admin' || u?.type === 'root'
}

export function userCan(u: User | null | undefined, p: UserPermission): boolean {
  return !!u?.permissions?.[p]
}

export function canAccessLibrary(u: User | null | undefined, libraryId: string): boolean {
  if (!u) return false
  if (userCan(u, 'accessAllLibraries')) return true
  return (u.librariesAccessible || []).includes(libraryId)
}

export function getMediaProgress(u: User | null | undefined, itemId: string, episodeId: string | null = null): MediaProgress | null {
  if (!u?.mediaProgress) return null
  return (
    u.mediaProgress.find((p) => {
      if (episodeId && p.episodeId !== episodeId) return false
      return p.libraryItemId === itemId
    }) ?? null
  )
}

export function getBookmarksForItem(u: User | null | undefined, itemId: string): AudioBookmark[] {
  if (!u?.bookmarks) return []
  return u.bookmarks.filter((b) => b.libraryItemId === itemId)
}

export function isSeriesRemovedFromContinueListening(u: User | null | undefined, seriesId: string): boolean {
  return !!u?.seriesHideFromContinueListening?.includes(seriesId)
}
