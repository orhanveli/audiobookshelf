import { useEffect, useState, type FormEvent } from 'react'
import type { AudioBookmark } from '@/api/types/user'
import { formatDatetime, secondsToTimestamp } from '@/lib/format'
import { api } from '@/lib/http'
import { useStrings } from '@/lib/i18n'
import { toast } from '@/lib/toast'
import { useSession } from '@/stores/session'
import { Btn } from '../ui/Btn'
import { TextInput } from '../ui/TextInput'
import { BookmarkItem } from './bookmarks/BookmarkItem'
import { Modal } from './Modal'

export interface BookmarksModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  libraryItemId: string
  bookmarks: AudioBookmark[]
  /** Legacy default 0; the item page leaves it out. */
  currentTime?: number
  playbackRate: number
  hideCreate?: boolean
  onSelect: (bookmark: AudioBookmark) => void
}

/** Legacy `modals/BookmarksModal.vue`. The user's bookmarks come back through the socket's `user_updated`. */
export function BookmarksModal({ open, onOpenChange, libraryItemId, bookmarks, currentTime = 0, playbackRate, hideCreate, onSelect }: BookmarksModalProps) {
  const strings = useStrings()
  const dateFormat = useSession((s) => s.serverSettings?.dateFormat)
  const timeFormat = useSession((s) => s.serverSettings?.timeFormat)
  const [newBookmarkTitle, setNewBookmarkTitle] = useState('')

  useEffect(() => {
    if (open) setNewBookmarkTitle('')
  }, [open])

  const canCreateBookmark = !bookmarks.find((bm) => Math.abs(currentTime - bm.time) < 1)

  const deleteBookmark = (bm: AudioBookmark) => {
    api
      .delete(`/api/me/item/${libraryItemId}/bookmark/${bm.time}`)
      .then(() => toast.success(strings.ToastBookmarkRemoveSuccess))
      .catch((error: unknown) => {
        toast.error(strings.ToastRemoveFailed)
        console.error(error)
      })
    onOpenChange(false)
  }

  const submitCreateBookmark = (e: FormEvent) => {
    e.preventDefault()
    const bookmark = {
      title: newBookmarkTitle || formatDatetime(Date.now(), dateFormat, timeFormat),
      time: Math.floor(currentTime)
    }
    api
      .post(`/api/me/item/${libraryItemId}/bookmark`, bookmark)
      .then(() => toast.success(strings.ToastBookmarkCreateSuccess))
      .catch((error: unknown) => {
        toast.error(strings.ToastBookmarkCreateFailed)
        console.error(error)
      })
    setNewBookmarkTitle('')
    onOpenChange(false)
  }

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      name="bookmarks"
      title={strings.LabelYourBookmarks}
      width={500}
      height="unset"
      outerContent={
        <div className="absolute top-0 left-0 p-5 w-2/3 overflow-hidden">
          <p className="text-3xl text-white truncate">{strings.LabelYourBookmarks}</p>
        </div>
      }
    >
      {open && (
        <div className="w-full rounded-lg bg-bg box-shadow-md relative" style={{ maxHeight: '80vh' }}>
          {bookmarks.length ? (
            <div className="h-full max-h-[calc(80vh-60px)] w-full relative overflow-y-auto overflow-x-hidden">
              {bookmarks.map((bookmark) => (
                <BookmarkItem key={bookmark.time} highlight={currentTime === bookmark.time} bookmark={bookmark} playbackRate={playbackRate} onClick={onSelect} onDelete={deleteBookmark} />
              ))}
            </div>
          ) : (
            <div className="flex h-32 items-center justify-center">
              <p className="text-xl">{strings.MessageNoBookmarks}</p>
            </div>
          )}

          {canCreateBookmark && !hideCreate && (
            <div className="w-full border-t border-white/10">
              <form onSubmit={submitCreateBookmark}>
                <div className="flex px-4 py-2 items-center text-center border-b border-white/10 text-white/80">
                  <div className="w-16 max-w-16 text-center">
                    <p className="text-sm font-mono text-gray-400">{secondsToTimestamp(currentTime / playbackRate)}</p>
                  </div>
                  <div className="grow px-2">
                    <TextInput value={newBookmarkTitle} onChange={setNewBookmarkTitle} placeholder="Note" className="w-full h-10" />
                  </div>
                  <Btn type="submit" color="bg-success" paddingX={4} className="h-10">
                    <span className="material-symbols text-2xl -mt-px">add</span>
                  </Btn>
                </div>
              </form>
            </div>
          )}
        </div>
      )}
    </Modal>
  )
}
