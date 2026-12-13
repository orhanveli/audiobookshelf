import { Link } from '@tanstack/react-router'
import { useState } from 'react'
import type { Playlist } from '@/api/types/misc'
import { PlaylistCover } from '@/components/covers/PlaylistCover'
import { Btn } from '@/components/ui/Btn'
import { cn } from '@/lib/cn'

export type PlaylistWithIncluded = Playlist & { isItemIncluded: boolean }

export interface UserPlaylistItemProps {
  playlist: PlaylistWithIncluded
  className?: string
  onAdd: (p: PlaylistWithIncluded) => void
  onRemove: (p: PlaylistWithIncluded) => void
  onClose: () => void
}

/** Legacy `modals/playlists/UserPlaylistItem.vue`: one row of the add-to-playlist list. */
export function UserPlaylistItem({ playlist, className, onAdd, onRemove, onClose }: UserPlaylistItemProps) {
  const [isHovering, setIsHovering] = useState(false)
  const isItemIncluded = !!playlist.isItemIncluded
  return (
    <div data-testid="playlist-item" className={cn('flex items-center px-4 py-2 justify-start relative hover:bg-black-400', className)} onMouseOver={() => setIsHovering(true)} onMouseLeave={() => setIsHovering(false)}>
      {isItemIncluded && <div className="absolute top-0 left-0 h-full w-1 bg-success z-10" />}
      <div className="w-16 max-w-16 text-center">
        <PlaylistCover items={playlist.items || []} width={64} height={64} />
      </div>
      <div className="grow overflow-hidden px-2">
        <Link to="/playlist/$id" params={{ id: playlist.id }} className="pl-2 pr-2 truncate hover:underline cursor-pointer" onClick={onClose}>
          {playlist.name}
        </Link>
      </div>
      <div className={cn('h-full flex items-center justify-end transform', isHovering ? 'transition-transform translate-0 w-16' : 'translate-x-40 w-0')}>
        {!isItemIncluded ? (
          <Btn
            color="bg-success"
            paddingX={3}
            small
            className="h-9"
            onClick={(e) => {
              e.stopPropagation()
              onAdd(playlist)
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
              onRemove(playlist)
            }}
          >
            <span className="material-symbols text-2xl pt-px">remove</span>
          </Btn>
        )}
      </div>
    </div>
  )
}
