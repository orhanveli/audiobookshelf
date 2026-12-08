import type { LibraryItem } from '@/api/types/library-item'
import { BookCover } from './BookCover'

/** Legacy `covers/CollectionCover.vue`: the first two book covers side by side (collections have no own cover). */
export function CollectionCover({ bookItems = [], width, height, bookCoverAspectRatio }: { bookItems?: LibraryItem[]; width: number; height: number; bookCoverAspectRatio: number }) {
  const sizeMultiplier = bookCoverAspectRatio === 1 ? width / (120 * 1.6 * 2) : width / 240
  return (
    <div className="relative rounded-xs overflow-hidden" style={{ width: width + 'px', height: height + 'px' }}>
      {bookItems.length ? (
        <div className="flex justify-center h-full relative bg-primary/95 rounded-xs">
          <div className="absolute top-0 left-0 w-full h-full bg-gray-400/5" />
          <BookCover libraryItem={bookItems[0]} width={width / 2} bookCoverAspectRatio={bookCoverAspectRatio} />
          {bookItems.length > 1 && <BookCover libraryItem={bookItems[1]} width={width / 2} bookCoverAspectRatio={bookCoverAspectRatio} />}
        </div>
      ) : (
        <div className="relative w-full h-full flex items-center justify-center p-2 bg-primary rounded-xs">
          <div className="absolute top-0 left-0 w-full h-full bg-gray-400/5" />
          <p className="text-white/60 text-center" style={{ fontSize: Math.min(1, sizeMultiplier) + 'rem' }}>
            Empty Collection
          </p>
        </div>
      )}
    </div>
  )
}
