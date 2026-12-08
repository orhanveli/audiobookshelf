import { useBookCoverAspectRatio } from '@/api/libraries'
import type { LibraryItem } from '@/api/types/library-item'
import type { Series } from '@/api/types/misc'
import { GroupCover } from '../covers/GroupCover'
import './search-cards.css'

/** Legacy `cards/SeriesSearchCard.vue` (global search result). */
export function SeriesSearchCard({ series, bookItems = [] }: { series: Series; bookItems?: LibraryItem[] }) {
  const bookCoverAspectRatio = useBookCoverAspectRatio()
  return (
    <div className="flex h-full px-1 overflow-hidden">
      <GroupCover id={series.id} name={series.name} bookItems={bookItems} width={60} height={60} bookCoverAspectRatio={bookCoverAspectRatio} />
      <div className="grow px-2 seriesSearchCardContent h-full">
        <p className="truncate text-sm">{series.name}</p>
      </div>
    </div>
  )
}
