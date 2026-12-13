import { Link } from '@tanstack/react-router'
import { useState } from 'react'
import { useBookCoverAspectRatio } from '@/api/libraries'
import type { ShelfGroup } from '@/api/types/bookshelf'
import { cn } from '@/lib/cn'
import { encode } from '@/lib/encode'
import { useLibraryStore } from '@/stores/library'
import { useUserSettings } from '@/stores/user-settings'
import { GroupCover } from '../covers/GroupCover'

export interface GroupCardProps {
  group: ShelfGroup | null | undefined
  width?: number
  height?: number
  className?: string
  /** Legacy `@click`. */
  onClick?: (group: ShelfGroup | null | undefined) => void
}

/** Legacy `cards/GroupCard.vue` (genre/tag groups on a home shelf). */
export function GroupCard({ group, width, height = 192, className, onClick }: GroupCardProps) {
  const bookCoverAspectRatio = useBookCoverAspectRatio()
  const sizeMultiplier = useUserSettings((s) => s.settings.bookshelfCoverSize / 120)
  const currentLibraryId = useLibraryStore((s) => s.currentLibraryId) ?? ''
  const [isHovering, setIsHovering] = useState(false)
  const cardHeight = height * sizeMultiplier
  const cardWidth = width || cardHeight * 2
  const bookItems = group?.books || []
  const groupName = group?.name || 'No Name'
  // Legacy linked `?filter=<type>.<$encode(name)>`; Vue Router decoded the query, so the filter holds the bare base64
  const filter = `${group?.type}.${decodeURIComponent(encode(groupName))}`

  return (
    <div className={cn('relative', className)}>
      <div className="rounded-xs h-full relative" style={{ width: cardWidth + 'px', height: cardHeight + 'px' }} onMouseOver={() => setIsHovering(true)} onMouseLeave={() => setIsHovering(false)} onClick={() => onClick?.(group)}>
        <Link to="/library/$library/bookshelf/{-$id}" params={{ library: currentLibraryId }} search={{ filter } as never} className="cursor-pointer">
          <div className={cn('w-full h-full relative', isHovering ? 'bg-black-400' : 'bg-primary')}>
            {/* Legacy also passed `type`, which GroupCover never read */}
            <GroupCover id={encode(groupName)} name={groupName} bookItems={bookItems} width={cardWidth} height={cardHeight} bookCoverAspectRatio={bookCoverAspectRatio} />

            {bookItems.length > 0 && (
              <div className={cn('bg-black/60 absolute top-0 left-0 w-full h-full flex items-center justify-center text-center transition-opacity z-30', !isHovering && 'opacity-0')} style={{ padding: `${sizeMultiplier}rem` }}>
                <p style={{ fontSize: 1.2 * sizeMultiplier + 'rem' }}>{groupName}</p>
              </div>
            )}

            <div className="absolute z-10 top-1.5e right-1.5e rounded-md leading-3e p-1e font-semibold text-white flex items-center justify-center" style={{ fontSize: '0.8em', backgroundColor: '#cd9d49dd' }}>
              {bookItems.length}
            </div>
          </div>
        </Link>
      </div>
    </div>
  )
}
