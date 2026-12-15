import { useQuery } from '@tanstack/react-query'
import { useEffect, useState, type FormEvent } from 'react'
import { qk } from '@/api/keys'
import { libraryPlaylistsQuery } from '@/api/playlists'
import { queryClient } from '@/api/query-client'
import type { LibraryWithFilterData } from '@/api/types/library'
import type { Playlist, PlaylistItemRef } from '@/api/types/misc'
import { Btn } from '@/components/ui/Btn'
import { TextInput } from '@/components/ui/TextInput'
import { Tooltip } from '@/components/ui/Tooltip'
import { ApiError, api } from '@/lib/http'
import { supplant, useStrings } from '@/lib/i18n'
import { toast } from '@/lib/toast'
import { useLibraryStore } from '@/stores/library'
import { useUiStore } from '@/stores/ui'
import { Modal } from '../Modal'
import { UserPlaylistItem, type PlaylistWithIncluded } from './UserPlaylistItem'

const toItemObjects = (items: PlaylistItemRef[]) => items.map((pi) => ({ libraryItemId: pi.libraryItem.id, episodeId: pi.episode ? pi.episode.id : null }))

function checkIsItemInPlaylist(playlist: Playlist, item: PlaylistItemRef) {
  if (item.episode) {
    const episodeId = item.episode.id
    return playlist.items.some((i) => i.libraryItemId === item.libraryItem.id && i.episodeId === episodeId)
  }
  return playlist.items.some((i) => i.libraryItemId === item.libraryItem.id)
}

/**
 * Legacy `components/modals/playlists/AddCreateModal.vue`. Mounted once by GlobalModals; open with
 * `openGlobalModal({ kind: 'playlists', items: [{ libraryItem, episode? }] })` (more than one item is a batch).
 */
export function AddCreateModal() {
  const strings = useStrings()
  const slot = useUiStore((s) => s.modals.playlists)
  const currentLibraryId = useLibraryStore((s) => s.currentLibraryId) ?? ''
  const { data: playlists = [] } = useQuery({ ...libraryPlaylistsQuery(currentLibraryId), enabled: false })
  const [newPlaylistName, setNewPlaylistName] = useState('')
  const [processing, setProcessing] = useState(false)

  const show = !!slot
  const selectedPlaylistItems = slot?.items ?? []
  const isBatch = selectedPlaylistItems.length > 1

  // Legacy `watch: show`: reload the list (legacy `setUserPlaylists` also set `numUserPlaylists`) and clear the name.
  useEffect(() => {
    if (!show) return
    setNewPlaylistName('')
    setProcessing(true)
    const libraryId = currentLibraryId
    queryClient
      .fetchQuery({ ...libraryPlaylistsQuery(libraryId), staleTime: 0 })
      .then((results) => queryClient.setQueryData<LibraryWithFilterData>(qk.library(libraryId), (old) => (old ? { ...old, numUserPlaylists: results.length } : old)))
      .catch((error: unknown) => {
        console.error('Failed to get playlists', error)
        toast.error(strings.ToastFailedToLoadData)
      })
      .finally(() => setProcessing(false))
  }, [show])

  const close = () => useUiStore.getState().closeGlobalModal('playlists')

  let title = ''
  if (selectedPlaylistItems.length) {
    const first = selectedPlaylistItems[0]
    if (isBatch) title = supplant(strings.MessageItemsSelected, [selectedPlaylistItems.length])
    else if (first.episode) title = first.episode.title
    else title = first.libraryItem.media.metadata.title || ''
  }

  const sortedPlaylists: PlaylistWithIncluded[] = playlists
    .map((playlist) => ({ isItemIncluded: !selectedPlaylistItems.some((item) => !checkIsItemInPlaylist(playlist, item)), ...playlist }))
    .sort((a, b) => {
      if (a.isItemIncluded !== b.isItemIncluded) return a.isItemIncluded ? -1 : 1
      return a.name.localeCompare(b.name)
    })

  const batchRequest = (playlist: PlaylistWithIncluded, op: 'add' | 'remove') => {
    if (!selectedPlaylistItems.length) return
    setProcessing(true)
    api
      .post(`/api/playlists/${playlist.id}/batch/${op}`, { items: toItemObjects(selectedPlaylistItems) })
      .then((updatedPlaylist) => {
        console.log(op === 'add' ? 'Items added to playlist' : 'Items removed from playlist', updatedPlaylist)
        setProcessing(false)
      })
      .catch((error: unknown) => {
        console.error(op === 'add' ? 'Failed to add items to playlist' : 'Failed to remove items from playlist', error)
        toast.error(strings.ToastFailedToUpdate)
        setProcessing(false)
      })
  }

  const submitCreatePlaylist = (e: FormEvent) => {
    e.preventDefault()
    if (!newPlaylistName || !selectedPlaylistItems.length) return
    setProcessing(true)
    api
      .post('/api/playlists', { items: toItemObjects(selectedPlaylistItems), libraryId: currentLibraryId, name: newPlaylistName })
      .then((data) => {
        console.log('New playlist created', data)
        setProcessing(false)
        setNewPlaylistName('')
      })
      .catch((error: unknown) => {
        console.error('Failed to create playlist', error)
        const errMsg = error instanceof ApiError && typeof error.data === 'string' ? error.data : ''
        toast.error(strings.ToastPlaylistCreateFailed + ': ' + errMsg)
        setProcessing(false)
      })
  }

  return (
    <Modal
      open={show}
      onOpenChange={(open) => !open && close()}
      name="playlists"
      processing={processing}
      width={500}
      height="unset"
      ariaLabel={isBatch ? supplant(strings.LabelAddToPlaylistBatch, [selectedPlaylistItems.length]) : strings.LabelAddToPlaylist}
      outerContent={
        <div className="absolute top-0 left-0 p-5 w-2/3 overflow-hidden pointer-events-none">
          <p className="text-3xl text-white truncate">{title}</p>
        </div>
      }
    >
      <div className="w-full rounded-lg bg-bg box-shadow-md overflow-y-auto overflow-x-hidden" style={{ maxHeight: '80vh' }}>
        {show && (
          <div className="w-full h-full">
            <div className="py-4 px-4">{!isBatch ? <h1 className="text-2xl">{strings.LabelAddToPlaylist}</h1> : <h1 className="text-2xl">{supplant(strings.LabelAddToPlaylistBatch, [selectedPlaylistItems.length])}</h1>}</div>
            <div className="w-full overflow-y-auto overflow-x-hidden max-h-96">
              <div>
                {sortedPlaylists.map((playlist) => (
                  <UserPlaylistItem key={playlist.id} playlist={playlist} className="list-complete-item" onAdd={(p) => batchRequest(p, 'add')} onRemove={(p) => batchRequest(p, 'remove')} onClose={close} />
                ))}
              </div>
            </div>
            {!playlists.length && (
              <div className="flex h-32 items-center justify-center text-center px-2">
                <div>
                  <p className="text-xl mb-2">{strings.MessageNoUserPlaylists}</p>
                  <div className="text-sm flex items-center justify-center text-gray-200">
                    <p>{strings.MessageNoUserPlaylistsHelp}</p>
                    <Tooltip html text={strings.LabelClickForMoreInfo} className="inline-flex ml-2">
                      <a href="https://audiobookshelf.org/docs/documentation/libraries/common-content/playlists" target="_blank" className="inline-flex">
                        <span className="material-symbols text-xl w-5 text-gray-200">help_outline</span>
                      </a>
                    </Tooltip>
                  </div>
                </div>
              </div>
            )}
            <div className="w-full h-px bg-white/10" />
            <form onSubmit={submitCreatePlaylist}>
              <div className="flex px-4 py-2 items-center text-center border-b border-white/10 text-white/80">
                <div className="grow px-2">
                  <TextInput value={newPlaylistName} onChange={setNewPlaylistName} placeholder={strings.PlaceholderNewPlaylist} className="w-full" />
                </div>
                <Btn type="submit" color="bg-success" paddingX={4} className="h-10">
                  {strings.ButtonCreate}
                </Btn>
              </div>
            </form>
          </div>
        )}
      </div>
    </Modal>
  )
}
