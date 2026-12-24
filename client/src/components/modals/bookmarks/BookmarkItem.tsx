import { useState, type FormEvent, type MouseEvent } from 'react'
import type { AudioBookmark } from '@/api/types/user'
import { cn } from '@/lib/cn'
import { secondsToTimestamp } from '@/lib/format'
import { api } from '@/lib/http'
import { useStrings } from '@/lib/i18n'
import { toast } from '@/lib/toast'
import { Btn } from '../../ui/Btn'
import { TextInput } from '../../ui/TextInput'

export interface BookmarkItemProps {
  bookmark: AudioBookmark
  highlight?: boolean
  playbackRate: number
  onClick: (bookmark: AudioBookmark) => void
  onDelete: (bookmark: AudioBookmark) => void
}

/** Legacy `modals/bookmarks/BookmarkItem.vue`: a row with hover edit/delete and inline rename (`PATCH /api/me/item/:id/bookmark`). */
export function BookmarkItem({ bookmark, highlight, playbackRate, onClick, onDelete }: BookmarkItemProps) {
  const strings = useStrings()
  const [isHovering, setIsHovering] = useState(false)
  const [isEditing, setIsEditing] = useState(false)
  const [newBookmarkTitle, setNewBookmarkTitle] = useState('')

  const click = (e: MouseEvent) => {
    e.stopPropagation()
    if (isEditing) return
    onClick(bookmark)
  }
  const editClick = (e: MouseEvent) => {
    e.stopPropagation()
    setNewBookmarkTitle(bookmark.title)
    setIsEditing(true)
    setIsHovering(false)
  }
  const deleteClick = (e: MouseEvent) => {
    e.stopPropagation()
    if (isEditing) return
    onDelete(bookmark)
  }
  const submitUpdate = (e: FormEvent) => {
    e.preventDefault()
    if (newBookmarkTitle === bookmark.title) return setIsEditing(false)
    api
      .patch(`/api/me/item/${bookmark.libraryItemId}/bookmark`, { ...bookmark, title: newBookmarkTitle })
      .then(() => setIsEditing(false))
      .catch((error: unknown) => {
        toast.error(strings.ToastFailedToUpdate)
        console.error(error)
      })
  }

  return (
    <div data-testid="bookmark-item" className={cn('flex items-center px-4 py-4 justify-start relative hover:bg-primary/10', highlight && 'bg-bg/60', !isEditing && 'cursor-pointer')} onClick={click} onMouseOver={() => !isEditing && setIsHovering(true)} onMouseLeave={() => setIsHovering(false)}>
      <div className="w-16 max-w-16 text-center">
        <p className="text-sm font-mono text-gray-400">{secondsToTimestamp(bookmark.time / playbackRate)}</p>
      </div>
      <div className="grow overflow-hidden px-2">
        {isEditing ? (
          <form onSubmit={submitUpdate}>
            <div className="flex items-center">
              <div className="grow pr-2">
                <TextInput value={newBookmarkTitle} onChange={setNewBookmarkTitle} placeholder="Note" className="w-full h-10" />
              </div>
              <Btn type="submit" color="bg-success" paddingX={4} className="h-10">
                <span className="material-symbols text-2xl -mt-px">forward</span>
              </Btn>
              <div className="pl-2 flex items-center">
                <span
                  className="material-symbols text-3xl text-white/70 hover:text-white/95 cursor-pointer"
                  onClick={(e) => {
                    e.stopPropagation()
                    e.preventDefault()
                    setIsEditing(false)
                  }}
                >
                  close
                </span>
              </div>
            </div>
          </form>
        ) : (
          <p className="pl-2 pr-2 truncate">{bookmark.title}</p>
        )}
      </div>
      {!isEditing && (
        <div className={cn('h-full flex items-center justify-end transform', isHovering ? 'transition-transform translate-0 w-16' : 'translate-x-40 w-0')}>
          <span className="material-symbols text-xl mr-2 text-gray-200 hover:text-yellow-400" onClick={editClick}>
            edit
          </span>
          <span className="material-symbols text-xl text-gray-200 hover:text-error cursor-pointer" onClick={deleteClick}>
            delete
          </span>
        </div>
      )}
    </div>
  )
}
