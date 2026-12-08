import type { LibraryItem } from '@/api/types/library-item'
import type { PodcastFeedEpisode } from '@/api/types/misc'

export interface EpisodeFeedProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  libraryItem: LibraryItem
  episodes: PodcastFeedEpisode[]
  downloadQueue: unknown[]
  episodesDownloading: unknown[]
}

/** Stub of legacy `components/modals/podcast/EpisodeFeed.vue`; Task 11 overwrites it and keeps these props. */
export function EpisodeFeed(_props: EpisodeFeedProps) {
  return null
}
