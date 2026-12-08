import type { Series } from '@/api/types/misc'

export interface BookShelfToolbarProps {
  /**
   * Legacy call sites: the bookshelf passes its `id || ''` (`''`, `series`, `collections`, `playlists`, `authors`); the other
   * pages pass `narrators`, `search`, `library-stats`, `podcast-search` or `recent-episodes`; the series page and the
   * library home pass none.
   */
  page?: string
  isHome?: boolean
  selectedSeries?: Series | null
  searchQuery?: string
}

/** Stub of legacy `components/app/BookShelfToolbar.vue`; Task 4 overwrites it and keeps these props. */
export function BookShelfToolbar(_props: BookShelfToolbarProps) {
  return null
}
