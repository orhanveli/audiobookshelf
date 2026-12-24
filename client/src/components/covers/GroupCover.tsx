import { useEffect, useRef, useState } from 'react'
import type { LibraryItem } from '@/api/types/library-item'
import { getLibraryItemCoverSrc } from '@/lib/covers'
import { useStrings } from '@/lib/i18n'

export interface GroupCoverProps {
  id: string
  name: string
  bookItems?: LibraryItem[]
  width: number
  height: number
  bookCoverAspectRatio: number
}

interface CoverData {
  id: string
  coverUrl: string
  showCoverBg: boolean
}

/** Whether a cover is letterboxed on its blurred self (legacy `buildCoverImg`): its ratio is off by more than 0.15. */
function loadShowCoverBg(src: string, bookCoverAspectRatio: number): Promise<boolean> {
  return new Promise((resolve) => {
    const image = new Image()
    image.onload = () => resolve(Math.abs(image.naturalHeight / image.naturalWidth - bookCoverAspectRatio) > 0.15)
    image.onerror = (err) => {
      console.error(err)
      resolve(false)
    }
    image.src = src
  })
}

/** Legacy `covers/GroupCover.vue` (series card): up to 10 covers fanned across the width. */
export function GroupCover({ id, name, bookItems = [], width, height, bookCoverAspectRatio }: GroupCoverProps) {
  const strings = useStrings()
  const [covers, setCovers] = useState<CoverData[] | null>(null)
  const sizeMultiplier = bookCoverAspectRatio === 1 ? width / (120 * 1.6 * 2) : width / 240

  // Keyed on the covers, not the array: parents rebuild `bookItems` on every render, and each run re-probes every image.
  const coversKey = bookItems.map((b) => b.id + ':' + b.updatedAt + ':' + (b.media?.coverPath ?? '')).join('|')
  const bookItemsRef = useRef(bookItems)
  bookItemsRef.current = bookItems

  useEffect(() => {
    let cancelled = false
    const validCovers = bookItemsRef.current
      .map((bookItem) => ({ id: bookItem.id, coverUrl: getLibraryItemCoverSrc(bookItem, '') }))
      .filter((b) => b.coverUrl !== '')
      .slice(0, 10)
    void Promise.all(validCovers.map(async (c) => ({ ...c, showCoverBg: validCovers.length === 1 || (await loadShowCoverBg(c.coverUrl, bookCoverAspectRatio)) }))).then((built) => !cancelled && setCovers(built))
    return () => {
      cancelled = true
    }
  }, [coversKey, bookCoverAspectRatio])

  const count = covers?.length ?? 0
  const coverWidth = count > 1 ? height / bookCoverAspectRatio : width
  const widthPer = count > 1 ? (width - coverWidth) / (count - 1) : width

  return (
    <div style={{ height: height + 'px', width: width + 'px' }} className="relative">
      {covers && !count && (
        <div className="absolute top-0 left-0 w-full h-full flex items-center justify-center box-shadow-book" style={{ padding: `${sizeMultiplier}rem` }}>
          <p style={{ fontSize: sizeMultiplier + 'rem' }}>{name}</p>
        </div>
      )}
      {count > 0 && (
        <div id={`group-cover-${id}`} className="w-full h-full relative box-shadow-book">
          {covers!.map((cover, i) => (
            <div key={cover.id} data-audiobook-id={cover.id} className="absolute top-0 box-shadow-book transition-transform" style={{ height: height + 'px', width: coverWidth + 'px', left: widthPer * i + 'px', zIndex: count - i, boxShadow: '4px 0px 4px #11111166' }}>
              {cover.showCoverBg && (
                <div className="absolute top-0 left-0 w-full h-full overflow-hidden rounded-xs bg-primary">
                  <div className="absolute cover-bg" style={{ backgroundImage: `url("${cover.coverUrl}")` }} />
                </div>
              )}
              <img src={cover.coverUrl} alt={`${name}, ${strings.LabelCover}`} aria-hidden className="absolute top-0 left-0 w-full h-full" style={{ objectFit: cover.showCoverBg ? 'contain' : 'cover' }} />
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
