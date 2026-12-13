import { Link } from '@tanstack/react-router'
import { useState } from 'react'
import type { Collection } from '@/api/types/misc'
import { CollectionCover } from '@/components/covers/CollectionCover'
import { Btn } from '@/components/ui/Btn'
import { cn } from '@/lib/cn'

export type CollectionWithIncluded = Collection & { isBookIncluded: boolean }

export interface CollectionItemProps {
  collection: CollectionWithIncluded
  bookCoverAspectRatio: number
  className?: string
  onAdd: (c: CollectionWithIncluded) => void
  onRemove: (c: CollectionWithIncluded) => void
  onClose: () => void
}

/** Legacy `modals/collections/CollectionItem.vue`: one row of the add-to-collection list. */
export function CollectionItem({ collection, bookCoverAspectRatio, className, onAdd, onRemove, onClose }: CollectionItemProps) {
  const [isHovering, setIsHovering] = useState(false)
  const isBookIncluded = !!collection.isBookIncluded
  return (
    <div data-testid="collection-item" className={cn('flex items-center px-4 py-2 justify-start relative hover:bg-black-400', className)} onMouseOver={() => setIsHovering(true)} onMouseLeave={() => setIsHovering(false)}>
      {isBookIncluded && <div className="absolute top-0 left-0 h-full w-1 bg-success z-10" />}
      <div className="w-20 max-w-20 text-center">
        <CollectionCover bookItems={collection.books || []} width={80} height={40 * bookCoverAspectRatio} bookCoverAspectRatio={bookCoverAspectRatio} />
      </div>
      <div className="grow overflow-hidden px-2">
        <Link to="/collection/$id" params={{ id: collection.id }} className="pl-2 pr-2 truncate hover:underline cursor-pointer" onClick={onClose}>
          {collection.name}
        </Link>
      </div>
      <div className={cn('h-full flex items-center justify-end transform', isHovering ? 'transition-transform translate-0 w-16' : 'translate-x-40 w-0')}>
        {!isBookIncluded ? (
          <Btn
            color="bg-success"
            paddingX={3}
            small
            className="h-9"
            onClick={(e) => {
              e.stopPropagation()
              onAdd(collection)
            }}
          >
            <span className="material-symbols text-2xl pt-px">add</span>
          </Btn>
        ) : (
          <Btn
            color="bg-error"
            paddingX={3}
            className="h-9"
            small
            onClick={(e) => {
              e.stopPropagation()
              onRemove(collection)
            }}
          >
            <span className="material-symbols text-2xl pt-px">remove</span>
          </Btn>
        )}
      </div>
    </div>
  )
}
