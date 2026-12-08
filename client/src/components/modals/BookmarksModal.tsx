import type { AudioBookmark } from '@/api/types/user'

export interface BookmarksModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  libraryItemId: string
  bookmarks: AudioBookmark[]
  /** Legacy default 0; the item page leaves it out. */
  currentTime?: number
  playbackRate: number
  hideCreate?: boolean
  onSelect: (bookmark: AudioBookmark) => void
}

/** Stub of legacy `components/modals/BookmarksModal.vue`; Task 9 overwrites it and keeps these props. */
export function BookmarksModal(_props: BookmarksModalProps) {
  return null
}
