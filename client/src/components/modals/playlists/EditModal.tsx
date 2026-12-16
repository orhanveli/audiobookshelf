import { useState, type FormEvent } from 'react'
import { PlaylistCover } from '@/components/covers/PlaylistCover'
import { Btn } from '@/components/ui/Btn'
import { TextareaWithLabel } from '@/components/ui/TextareaWithLabel'
import { TextInputWithLabel } from '@/components/ui/TextInputWithLabel'
import { api } from '@/lib/http'
import { supplant, useStrings } from '@/lib/i18n'
import { userCan } from '@/lib/permissions'
import { toast } from '@/lib/toast'
import { useSession } from '@/stores/session'
import { useUiStore } from '@/stores/ui'
import { Modal } from '../Modal'

/** Legacy `components/modals/playlists/EditModal.vue`. Mounted once by GlobalModals; open with `openGlobalModal({ kind: 'editPlaylist', playlist })`. */
export function EditModal() {
  const strings = useStrings()
  const slot = useUiStore((s) => s.modals.editPlaylist)
  const userCanDelete = useSession((s) => userCan(s.user, 'delete'))
  const [processing, setProcessing] = useState(false)
  const [newPlaylistName, setNewPlaylistName] = useState<string | null>(null)
  const [newPlaylistDescription, setNewPlaylistDescription] = useState<string | null>(null)

  const show = !!slot
  const playlist = slot?.playlist
  const playlistName = playlist?.name
  const items = playlist?.items || []

  // Legacy `watch: show`: init on every open, during render so no frame shows the previous open's values.
  const [wasShown, setWasShown] = useState(false)
  if (show !== wasShown) {
    setWasShown(show)
    if (show) {
      setNewPlaylistName(playlistName ?? null)
      setNewPlaylistDescription(playlist?.description || '')
    }
  }

  const close = () => useUiStore.getState().closeGlobalModal('editPlaylist')

  const removePlaylist = () => {
    if (!playlist) return
    setProcessing(true)
    api
      .delete(`/api/playlists/${playlist.id}`)
      .then(() => {
        close()
        toast.success(strings.ToastPlaylistRemoveSuccess)
      })
      .catch((error: unknown) => {
        console.error('Failed to remove playlist', error)
        toast.error(strings.ToastRemoveFailed)
      })
      .finally(() => setProcessing(false))
  }

  const removeClick = () => {
    useUiStore.getState().showConfirm({
      message: supplant(strings.MessageConfirmRemovePlaylist, [playlistName]),
      callback: (confirmed) => {
        if (confirmed) removePlaylist()
      },
      type: 'yesNo'
    })
  }

  const submitForm = (e: FormEvent) => {
    e.preventDefault()
    if (!playlist) return
    if (newPlaylistName === playlistName && newPlaylistDescription === playlist.description) return
    if (!newPlaylistName) {
      toast.error(strings.ToastNameRequired)
      return
    }
    setProcessing(true)
    api
      .patch(`/api/playlists/${playlist.id}`, { name: newPlaylistName, description: newPlaylistDescription || null })
      .then((updated) => {
        console.log('Playlist Updated', updated)
        setProcessing(false)
        close()
        toast.success(strings.ToastPlaylistUpdateSuccess)
      })
      .catch((error: unknown) => {
        console.error('Failed to update playlist', error)
        setProcessing(false)
        toast.error(strings.ToastFailedToUpdate)
      })
  }

  return (
    <Modal
      open={show}
      onOpenChange={(open) => !open && close()}
      name="edit-playlist"
      width={700}
      height="unset"
      processing={processing}
      title={strings.HeaderPlaylist}
      outerContent={
        <div className="absolute top-0 left-0 p-5 w-2/3 overflow-hidden">
          <p className="text-3xl text-white truncate">{strings.HeaderPlaylist}</p>
        </div>
      }
    >
      <div className="p-4 w-full text-sm py-6 rounded-lg bg-bg shadow-lg border border-black-300 relative overflow-hidden" style={{ minHeight: '400px', maxHeight: '80vh' }}>
        <form onSubmit={submitForm}>
          <div className="flex">
            <div>
              <PlaylistCover items={items} width={200} height={200} />
            </div>
            <div className="grow px-4">
              <TextInputWithLabel value={newPlaylistName} onChange={setNewPlaylistName} label={strings.LabelName} className="mb-2" />
              <TextareaWithLabel value={newPlaylistDescription} onChange={setNewPlaylistDescription} label={strings.LabelDescription} />
            </div>
          </div>
          <div className="absolute bottom-0 left-0 right-0 w-full py-2 px-4 flex">
            {userCanDelete && (
              <Btn
                small
                color="bg-error"
                type="button"
                onClick={(e) => {
                  e.stopPropagation()
                  removeClick()
                }}
              >
                {strings.ButtonRemove}
              </Btn>
            )}
            <div className="grow" />
            <Btn color="bg-success" type="submit">
              {strings.ButtonSave}
            </Btn>
          </div>
        </form>
      </div>
    </Modal>
  )
}
