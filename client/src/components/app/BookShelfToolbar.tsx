import type { Series } from '@/api/types/misc'

export interface BookShelfToolbarProps {
  /** Bookshelf page id (`''`, `series`, `collections`, `playlists`, `authors`); legacy passed `id || ''`. */
  page?: string
  isHome?: boolean
  selectedSeries?: Series | null
  searchQuery?: string
}

/** Stub of legacy `components/app/BookShelfToolbar.vue`; Task 4 overwrites it and keeps these props. */
export function BookShelfToolbar(_props: BookShelfToolbarProps) {
  return null
}
