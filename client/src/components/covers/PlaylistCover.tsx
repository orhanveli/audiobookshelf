import type { PlaylistItem } from '@/api/types/misc'
import { BookCover } from './BookCover'

/** Legacy `libraryItemCovers`: one cover, or a 2×2 grid (two items in a checker pattern). */
export function playlistCovers<T>(items: { libraryItem?: T }[]): (T | undefined)[] {
  if (!items.length) return []
  if (items.length === 1) return [items[0].libraryItem]
  const covers: (T | undefined)[] = []
  for (let i = 0; i < 4; i++) {
    let index = i % items.length
    if (items.length === 2 && i >= 2) index = (i + 1) % 2 // for playlists with 2 items show covers in checker pattern
    covers.push(items[index].libraryItem)
  }
  return covers
}

/** Legacy `covers/PlaylistCover.vue`. */
export function PlaylistCover({ items = [], width, height }: { items?: PlaylistItem[]; width: number; height: number }) {
  const covers = playlistCovers(items)
  const itemCoverWidth = covers.length === 1 ? width : width / 2
  return (
    <div className="relative rounded-xs overflow-hidden" style={{ width: width + 'px', height: height + 'px' }}>
      {items.length ? (
        <div className="flex flex-wrap justify-center h-full relative bg-primary/95 rounded-xs">
          <div className="absolute top-0 left-0 w-full h-full bg-gray-400/5" />
          {covers.map((li, index) => (
            <BookCover key={index} libraryItem={li} width={itemCoverWidth} bookCoverAspectRatio={1} />
          ))}
        </div>
      ) : (
        <div className="relative w-full h-full flex items-center justify-center p-2 bg-primary rounded-xs">
          <div className="absolute top-0 left-0 w-full h-full bg-gray-400/5" />
        </div>
      )}
    </div>
  )
}
