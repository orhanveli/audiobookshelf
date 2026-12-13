import { useState } from 'react'
import { useBookCoverAspectRatio } from '@/api/libraries'
import type { ExpandedBook } from '@/api/types/collections'
import { elapsedPrettyExtended } from '@/lib/format'
import { api } from '@/lib/http'
import { useStrings } from '@/lib/i18n'
import { toast } from '@/lib/toast'
import { BookTableRow } from './collection/BookTableRow'
import { openEditItem } from '../widgets/ItemSlider'
import { SortableRows } from './library/SortableRows'
import './CollectionBooksTable.css'

/** Legacy `tables/CollectionBooksTable.vue`: the collection's books, drag to reorder. */
export function CollectionBooksTable({ collectionId, books }: { collectionId: string; books: ExpandedBook[] }) {
  const strings = useStrings()
  const bookCoverAspectRatio = useBookCoverAspectRatio()
  const [drag, setDrag] = useState(false)
  // Legacy `booksCopy`, re-initialised whenever the books prop changes.
  const [booksCopy, setBooksCopy] = useState(books)
  const [prevBooks, setPrevBooks] = useState(books)
  if (prevBooks !== books) {
    setPrevBooks(books)
    setBooksCopy(books)
  }

  const totalDuration = books.reduce((total, book) => total + (book.media.duration as number), 0)

  const reorder = (next: ExpandedBook[]) => {
    setBooksCopy(next)
    api
      .patch(`/api/collections/${collectionId}`, { books: next.map((b) => b.id) })
      .then((collection) => console.log('Collection updated', collection))
      .catch((error: unknown) => {
        console.error('Failed to update collection', error)
        toast.error(strings.ToastFailedToUpdate)
      })
  }

  return (
    <div className="w-full bg-primary/40">
      <div className="w-full h-14 flex items-center px-4 md:px-6 py-2 bg-primary">
        <p className="pr-4">{strings.HeaderCollectionItems}</p>
        <div className="w-6 h-6 md:w-7 md:h-7 bg-white/10 rounded-full flex items-center justify-center">
          <span className="text-xs md:text-sm font-mono leading-none">{books.length}</span>
        </div>
        <div className="grow" />
        {!!totalDuration && <p className="text-sm text-gray-200">{elapsedPrettyExtended(totalDuration)}</p>}
      </div>
      <SortableRows items={booksCopy} onReorder={reorder} onDragStart={() => setDrag(true)} onDragEnd={() => setDrag(false)} renderItem={(book, { handle }) => <BookTableRow collectionId={collectionId} book={book} isDragging={drag} bookCoverAspectRatio={bookCoverAspectRatio} handle={handle} onEdit={(b) => openEditItem(books, b)} />} />
    </div>
  )
}
