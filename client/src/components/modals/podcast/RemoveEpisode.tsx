import type { LibraryItem, PodcastEpisode } from '@/api/types/library-item'

export interface RemoveEpisodeProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  libraryItem: LibraryItem
  episodes: PodcastEpisode[]
  /** Legacy `@clearSelected`. */
  onClearSelected?: () => void
}

/** Stub of legacy `components/modals/podcast/RemoveEpisode.vue`; Task 11 overwrites it and keeps these props. */
export function RemoveEpisode(_props: RemoveEpisodeProps) {
  return null
}
