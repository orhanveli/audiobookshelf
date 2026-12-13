import { useNavigate } from '@tanstack/react-router'
import { useState, type CSSProperties, type MouseEvent } from 'react'
import type { Playlist } from '@/api/types/misc'
import { cn } from '@/lib/cn'
import { Constants } from '@/lib/constants'
import { userCan } from '@/lib/permissions'
import { useSession } from '@/stores/session'
import { useUserSettings } from '@/stores/user-settings'
import { PlaylistCover } from '../covers/PlaylistCover'

export interface LazyPlaylistCardProps {
  index: number
  /** Legacy `playlistMount`. */
  playlistMount: Playlist | null | undefined
  width?: number
  height?: number
  bookshelfView?: number
  onEdit?: (playlist: Playlist) => void
  className?: string
  style?: CSSProperties
}

const prevent = (e: MouseEvent) => e.preventDefault()

/** Legacy `cards/LazyPlaylistCard.vue`. */
export function LazyPlaylistCard({ index, playlistMount, width, height = 192, bookshelfView = 0, onEdit, className, style }: LazyPlaylistCardProps) {
  const navigate = useNavigate()
  const sizeMultiplier = useUserSettings((s) => s.settings.bookshelfCoverSize / 120)
  const userCanUpdate = useSession((s) => userCan(s.user, 'update'))
  const [isHovering, setIsHovering] = useState(false)
  const playlist = playlistMount ?? null
  const coverHeight = height * sizeMultiplier
  const cardWidth = width || coverHeight
  const labelFontSize = width !== undefined && width < 160 ? 0.75 : 0.9
  const title = playlist ? playlist.name : ''
  const items = playlist ? playlist.items || [] : []
  const isAlternativeBookshelfView = bookshelfView == Constants.BookshelfView.DETAIL

  const clickCard = () => {
    if (!playlist) return
    void navigate({ to: `/playlist/${playlist.id}` })
  }
  const clickEdit = (e: MouseEvent) => {
    e.stopPropagation()
    e.preventDefault()
    if (playlist) onEdit?.(playlist)
  }

  return (
    <div id={`playlist-card-${index}`} role="button" style={{ width: cardWidth + 'px', fontSize: sizeMultiplier + 'rem', ...style }} className={cn('absolute top-0 left-0 rounded-xs z-30 cursor-pointer', className)} onMouseDown={prevent} onMouseUp={prevent} onMouseMove={prevent} onMouseOver={() => setIsHovering(true)} onMouseLeave={() => setIsHovering(false)} onClick={clickCard}>
      <div className="relative" style={{ height: coverHeight + 'px' }}>
        <div className="absolute top-0 left-0 w-full box-shadow-book shadow-height" />
        <div className="w-full h-full bg-primary relative rounded-sm overflow-hidden">
          <PlaylistCover items={items} width={cardWidth} height={coverHeight} />
        </div>
        <div style={isHovering && userCanUpdate ? undefined : { display: 'none' }} className="w-full h-full absolute top-0 left-0 z-10 bg-black/40 pointer-events-none">
          <div className="absolute pointer-events-auto" style={{ top: '0.5em', right: '0.5em' }} onClick={clickEdit}>
            <span className="material-symbols text-white/75 hover:text-white/100" style={{ fontSize: '1.25em' }}>
              edit
            </span>
          </div>
        </div>
      </div>

      {!isAlternativeBookshelfView ? (
        // Legacy bug kept: the placard reads the `width` prop, so `Math.min(200, undefined)` is NaN and Vue dropped the style
        <div className="categoryPlacard absolute z-30 -bottom-6e left-0 right-0 mx-auto h-6e rounded-md text-center" style={width !== undefined ? { width: Math.min(200, width) + 'px' } : undefined}>
          <div className="w-full h-full shinyBlack flex items-center justify-center rounded-xs border" style={{ padding: '0em 0.5em' }}>
            <p className="truncate" style={{ fontSize: labelFontSize + 'em' }}>
              {title}
            </p>
          </div>
        </div>
      ) : (
        <div className="relative z-30 left-0 right-0 mx-auto h-8e py-1e rounded-md text-center">
          <p className="truncate" style={{ fontSize: labelFontSize + 'em' }}>
            {title}
          </p>
        </div>
      )}
    </div>
  )
}
