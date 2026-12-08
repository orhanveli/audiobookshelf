import { useBookCoverAspectRatio } from '@/api/libraries'
import type { LibraryItem } from '@/api/types/library-item'
import { supplant, useStrings } from '@/lib/i18n'
import { BookCover } from '../covers/BookCover'
import './search-cards.css'

/** Legacy `cards/ItemSearchCard.vue` (global search result). */
export function ItemSearchCard({ libraryItem }: { libraryItem: LibraryItem }) {
  const strings = useStrings()
  const bookCoverAspectRatio = useBookCoverAspectRatio()
  const coverWidth = bookCoverAspectRatio === 1 ? 50 * 1.2 : 50
  const metadata = libraryItem.media?.metadata ?? {}
  const authorName = (libraryItem.mediaType === 'podcast' ? libraryItem.media.metadata.author : libraryItem.media.metadata.authorName) || 'Unknown'
  const subtitle = 'subtitle' in metadata ? metadata.subtitle : ''
  return (
    <div className="flex items-center h-full px-1 overflow-hidden">
      <BookCover libraryItem={libraryItem} width={coverWidth} bookCoverAspectRatio={bookCoverAspectRatio} />
      <div className="grow px-2 audiobookSearchCardContent">
        <p className="truncate text-sm">{metadata.title || 'No Title'}</p>
        {subtitle && <p className="truncate text-xs text-gray-300">{subtitle}</p>}
        <p className="text-xs text-gray-200 truncate">{supplant(strings.LabelByAuthor, [authorName])}</p>
      </div>
    </div>
  )
}
