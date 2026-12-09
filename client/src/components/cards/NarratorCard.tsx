import { Link } from '@tanstack/react-router'
import { encode } from '@/lib/encode'
import { useLibraryStore } from '@/stores/library'
import { useUserSettings } from '@/stores/user-settings'

export interface NarratorCardProps {
  narrator?: { name?: string; numBooks?: number; books?: unknown[] } | null
  /** Unused, like legacy (the card is always 1.5 × its height wide). */
  width?: number
  height?: number
  className?: string
}

/** Legacy `cards/NarratorCard.vue`. */
export function NarratorCard({ narrator, height = 100, className }: NarratorCardProps) {
  const currentLibraryId = useLibraryStore((s) => s.currentLibraryId) ?? ''
  const sizeMultiplier = useUserSettings((s) => s.settings.bookshelfCoverSize / 120)
  const cardHeight = height * sizeMultiplier
  const cardWidth = cardHeight * 1.5
  const name = narrator?.name || ''
  const numBooks = narrator?.numBooks || narrator?.books?.length || 0
  return (
    <div className={className}>
      {/* Legacy linked `?filter=narrators.<$encode(name)>`; Vue Router decoded the query, so the filter holds the bare base64. */}
      <Link to="/library/$library/bookshelf/{-$id}" params={{ library: currentLibraryId }} search={{ filter: `narrators.${decodeURIComponent(encode(name))}` } as never}>
        <div data-testid="card" style={{ width: cardWidth + 'px', height: cardHeight + 'px', fontSize: sizeMultiplier + 'rem' }} className="bg-primary box-shadow-book rounded-md relative overflow-hidden">
          <div className="absolute inset-0 w-full h-full flex items-center justify-center pointer-events-none opacity-40">
            <span className="material-symbols text-[10em]">&#xe91f;</span>
          </div>

          {/* Narrator name & num books overlay */}
          <div className="absolute bottom-0 left-0 w-full py-1e bg-black/60 px-2e">
            <p data-testid="name" className="text-center font-semibold truncate text-gray-200" style={{ fontSize: '0.75em' }}>
              {name}
            </p>
            <p data-testid="numBooks" className="text-center text-gray-200" style={{ fontSize: '0.65em' }}>
              {numBooks} Book{numBooks === 1 ? '' : 's'}
            </p>
          </div>
        </div>
      </Link>
    </div>
  )
}
