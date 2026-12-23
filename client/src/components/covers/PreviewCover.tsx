import { useEffect, useState, type SyntheticEvent } from 'react'
import { routerBasePath } from '@/config'
import { placeholderCoverSrc } from '@/lib/covers'

export interface PreviewCoverProps {
  src: string | null | undefined
  width?: number
  showOpenNewTab?: boolean
  bookCoverAspectRatio: number
  showResolution?: boolean
}

/** Legacy `covers/PreviewCover.vue`: a cover from a URL with its resolution and an open-in-new-tab button. */
export function PreviewCover({ src, width = 120, showOpenNewTab, bookCoverAspectRatio, showResolution = true }: PreviewCoverProps) {
  const [imageFailed, setImageFailed] = useState(false)
  const [showCoverBg, setShowCoverBg] = useState(false)
  const [isHovering, setIsHovering] = useState(false)
  const [natural, setNatural] = useState({ width: 0, height: 0 })
  const sizeMultiplier = width / 120
  const invalidCoverFontSize = Math.max(sizeMultiplier * 0.8, 0.5)
  const placeholderCoverPadding = 0.8 * sizeMultiplier
  // `src` can come from a metadata provider's search results: only a web address becomes a link
  const isWebUrl = !!src && /^https?:\/\//i.test(src)
  const resolution = natural.width && natural.height ? `${natural.width}×${natural.height}px` : null

  useEffect(() => setImageFailed(false), [src])

  const imageLoaded = (e: SyntheticEvent<HTMLImageElement>) => {
    if (src === placeholderCoverSrc) return
    const { naturalWidth, naturalHeight } = e.currentTarget
    setNatural({ width: naturalWidth, height: naturalHeight })
    // If image aspect ratio is <= 1.45 or >= 1.75 then use cover bg, otherwise stretch to fit
    setShowCoverBg(Math.abs(naturalHeight / naturalWidth - bookCoverAspectRatio) > 0.15)
  }
  const imageError = (err: SyntheticEvent) => {
    console.error('ImgError', err)
    setImageFailed(true)
  }

  return (
    <div className="relative rounded-xs" style={{ height: width * bookCoverAspectRatio + 'px', width: width + 'px', maxWidth: width + 'px', minWidth: width + 'px' }} onMouseOver={() => setIsHovering(true)} onMouseLeave={() => setIsHovering(false)}>
      <div className="w-full h-full relative overflow-hidden">
        <div className="absolute top-0 left-0 w-full h-full overflow-hidden rounded-xs bg-primary" style={{ display: showCoverBg ? undefined : 'none' }}>
          <div className="absolute cover-bg" style={showCoverBg && src ? { backgroundImage: `url("${src}")` } : undefined} />
        </div>
        <img src={src ?? undefined} onError={imageError} onLoad={imageLoaded} className={`w-full h-full absolute top-0 left-0 ${showCoverBg ? 'object-contain' : 'object-fill'}`} />
        {!imageFailed && showOpenNewTab && isHovering && isWebUrl && (
          <a href={src} onClick={(e) => e.stopPropagation()} target="_blank" rel="noreferrer" className="absolute bg-primary flex items-center justify-center shadow-xs rounded-full hover:scale-110 transform duration-100" style={{ top: sizeMultiplier * 0.5 + 'rem', right: sizeMultiplier * 0.5 + 'rem', width: 2.5 * sizeMultiplier + 'rem', height: 2.5 * sizeMultiplier + 'rem' }}>
            <span className="material-symbols" style={{ fontSize: sizeMultiplier * 1.75 + 'rem' }}>
              open_in_new
            </span>
          </a>
        )}
      </div>
      {imageFailed && (
        <div className="absolute top-0 left-0 right-0 bottom-0 w-full h-full bg-red-100" style={{ padding: placeholderCoverPadding + 'rem' }}>
          <div className="w-full h-full border-2 border-error flex flex-col items-center justify-center">
            {width > 100 && <img src={`${routerBasePath}/Logo.png`} className="mb-2" style={{ height: 40 * sizeMultiplier + 'px' }} />}
            <p className="text-center text-error" style={{ fontSize: invalidCoverFontSize + 'rem' }}>
              Invalid Cover
            </p>
          </div>
        </div>
      )}
      {!imageFailed && showResolution && resolution && <p className="absolute -bottom-5 left-0 right-0 mx-auto text-xs text-gray-300 text-center">{resolution}</p>}
    </div>
  )
}
