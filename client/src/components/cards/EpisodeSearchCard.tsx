import { useBookCoverAspectRatio } from '@/api/libraries'
import type { LibraryItem, PodcastEpisode } from '@/api/types/library-item'
import { BookCover } from '../covers/BookCover'
import './search-cards.css'

/** Legacy `cards/EpisodeSearchCard.vue` (global search result). */
export function EpisodeSearchCard({ libraryItem, episode }: { libraryItem: LibraryItem; episode: PodcastEpisode }) {
  const bookCoverAspectRatio = useBookCoverAspectRatio()
  const coverWidth = bookCoverAspectRatio === 1 ? 50 * 1.2 : 50
  return (
    <div className="flex items-center h-full px-1 overflow-hidden">
      <BookCover libraryItem={libraryItem} width={coverWidth} bookCoverAspectRatio={bookCoverAspectRatio} />
      <div className="grow px-2 episodeSearchCardContent">
        <p className="truncate text-sm">{episode.title || 'No Title'}</p>
        <p className="text-xs text-gray-200 truncate">{libraryItem.media?.metadata?.title || 'No Title'}</p>
      </div>
    </div>
  )
}
