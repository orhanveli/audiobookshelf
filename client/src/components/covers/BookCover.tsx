import { useEffect, useRef, useState, type SyntheticEvent } from 'react'
import type { LibraryItem } from '@/api/types/library-item'
import { routerBasePath } from '@/config'
import { getLibraryItemCoverSrc, placeholderCoverSrc } from '@/lib/covers'
import { useUiStore } from '@/stores/ui'
import { LoadingSpinner } from '../widgets/LoadingSpinner'

export interface BookCoverProps {
  libraryItem: LibraryItem | null | undefined
  width?: number
  expandOnClick?: boolean
  bookCoverAspectRatio: number
  className?: string
}

/** Legacy `covers/BookCover.vue`: the cover, letterboxed on its blurred self when its ratio is off by more than 0.15. */
export function BookCover({ libraryItem, width = 120, expandOnClick, bookCoverAspectRatio, className }: BookCoverProps) {
  const [loading, setLoading] = useState(true)
  const [imageFailed, setImageFailed] = useState(false)
  const [showCoverBg, setShowCoverBg] = useState(false)
  const [imageReady, setImageReady] = useState(false)
  const imgRef = useRef<HTMLImageElement>(null)

  const media = libraryItem?.media
  const metadata = media?.metadata
  const title = metadata?.title || 'No Title'
  const titleCleaned = title.length > 60 ? title.slice(0, 57) + '...' : title
  const authors = metadata && 'authors' in metadata ? metadata.authors || [] : []
  const author = authors.map((au) => au.name).join(', ')
  const authorCleaned = author.length > 30 ? author.slice(0, 27) + '...' : author
  const fullCoverUrl = libraryItem ? getLibraryItemCoverSrc(libraryItem, placeholderCoverSrc) : null
  const cover = media?.coverPath || placeholderCoverSrc
  const hasCover = !!media?.coverPath
  const sizeMultiplier = width / (bookCoverAspectRatio === 1 ? 192 : 120)
  const titleFontSize = 0.75 * sizeMultiplier
  const authorFontSize = 0.6 * sizeMultiplier
  const placeholderCoverPadding = 0.8 * sizeMultiplier
  const authorBottom = 0.75 * sizeMultiplier
  const height = width * bookCoverAspectRatio

  useEffect(() => setImageFailed(false), [cover])

  const imageLoaded = (e: SyntheticEvent<HTMLImageElement>) => {
    setLoading(false)
    setImageReady(true)
    if (cover !== placeholderCoverSrc) {
      const { naturalWidth, naturalHeight } = e.currentTarget
      // If image aspect ratio is <= 1.45 or >= 1.75 then use cover bg, otherwise stretch to fit
      setShowCoverBg(Math.abs(naturalHeight / naturalWidth - bookCoverAspectRatio) > 0.15)
    }
  }
  const imageError = (err: SyntheticEvent) => {
    setLoading(false)
    console.error('ImgError', err)
    setImageFailed(true)
  }
  const clickCover = () => {
    if (expandOnClick && libraryItem) useUiStore.getState().openGlobalModal({ kind: 'rawCover', url: getLibraryItemCoverSrc(libraryItem, placeholderCoverSrc, true) })
  }

  return (
    <div data-testid="book-cover" className={`relative rounded-xs overflow-hidden ${className ?? ''}`} style={{ height: height + 'px', width: width + 'px', maxWidth: width + 'px', minWidth: width + 'px' }}>
      <div className="w-full h-full relative bg-bg">
        <div className="absolute top-0 left-0 w-full h-full overflow-hidden rounded-xs bg-primary" style={{ display: showCoverBg ? undefined : 'none' }}>
          <div className="absolute cover-bg" style={showCoverBg && fullCoverUrl ? { backgroundImage: `url("${fullCoverUrl}")` } : undefined} />
        </div>

        {libraryItem && fullCoverUrl && <img ref={imgRef} src={fullCoverUrl} loading="lazy" draggable={false} onError={imageError} onLoad={imageLoaded} className={`w-full h-full absolute top-0 left-0 z-10 duration-300 transition-opacity ${showCoverBg ? 'object-contain' : 'object-fill'}`} style={{ opacity: imageReady ? '1' : '0' }} onClick={clickCover} />}

        <div className="absolute top-0 left-0 h-full w-full flex items-center justify-center" style={{ display: loading && libraryItem ? undefined : 'none' }}>
          <p className="text-center" style={{ fontSize: 0.75 * sizeMultiplier + 'rem' }}>
            {title}
          </p>
          <div className="absolute top-2 right-2">
            <LoadingSpinner />
          </div>
        </div>
      </div>

      {imageFailed && (
        <div className="absolute top-0 left-0 right-0 bottom-0 w-full h-full bg-red-100" style={{ padding: placeholderCoverPadding + 'rem' }}>
          <div className="w-full h-full border-2 border-error flex flex-col items-center justify-center">
            <img src={`${routerBasePath}/Logo.png`} loading="lazy" className="mb-2" style={{ height: 64 * sizeMultiplier + 'px' }} />
            <p className="text-center text-error" style={{ fontSize: titleFontSize + 'rem' }}>
              Invalid Cover
            </p>
          </div>
        </div>
      )}

      {!hasCover && (
        <div className="absolute top-0 left-0 right-0 bottom-0 w-full h-full flex items-center justify-center z-10" style={{ padding: placeholderCoverPadding + 'rem' }}>
          <div>
            <p className="text-center" style={{ color: 'rgb(247 223 187)', fontSize: titleFontSize + 'rem' }}>
              {titleCleaned}
            </p>
          </div>
        </div>
      )}
      {!hasCover && (
        <div className="absolute left-0 right-0 w-full flex items-center justify-center z-10" style={{ padding: placeholderCoverPadding + 'rem', bottom: authorBottom + 'rem' }}>
          <p className="text-center" style={{ color: 'rgb(247 223 187)', opacity: 0.75, fontSize: authorFontSize + 'rem' }}>
            {authorCleaned}
          </p>
        </div>
      )}
    </div>
  )
}
