import { Link } from '@tanstack/react-router'
import { useState, type MouseEvent } from 'react'
import { useLibraryNarrators } from '@/api/bookshelf'
import type { LibraryNarrator } from '@/api/types/bookshelf'
import { BookShelfToolbar } from '@/components/app/BookShelfToolbar'
import { Btn } from '@/components/ui/Btn'
import { IconBtn } from '@/components/ui/IconBtn'
import { LoadingIndicator } from '@/components/ui/LoadingIndicator'
import { TextInput } from '@/components/ui/TextInput'
import { api } from '@/lib/http'
import { getString, useStrings } from '@/lib/i18n'
import { userCan } from '@/lib/permissions'
import { toast } from '@/lib/toast'
import { useLibraryStore } from '@/stores/library'
import { usePlayerStore } from '@/stores/player'
import { useSession } from '@/stores/session'
import { useUiStore } from '@/stores/ui'

/** Legacy `pages/library/_library/narrators.vue`. */
export function Page() {
  const strings = useStrings()
  const streamLibraryItem = usePlayerStore((s) => s.streamLibraryItem)
  const currentLibraryId = useLibraryStore((s) => s.currentLibraryId) ?? ''
  const userCanUpdate = useSession((s) => userCan(s.user, 'update'))
  const { data: narrators = [], isLoading, refetch } = useLibraryNarrators(currentLibraryId)
  const [busy, setBusy] = useState(false)
  const [selectedNarrator, setSelectedNarrator] = useState<LibraryNarrator | null>(null)
  const [newNarratorName, setNewNarratorName] = useState<string | null>(null)
  const loading = isLoading || busy

  // Legacy `init`: reload the list, then hide the loading overlay
  const init = () => void refetch().finally(() => setBusy(false))
  const toastUpdated = (data: { updated?: number }) => (data.updated ? toast.success(getString('MessageItemsUpdated', [data.updated])) : toast.info(strings.MessageNoUpdatesWereNecessary))

  const removeClick = (narrator: LibraryNarrator) =>
    useUiStore.getState().showConfirm({
      message: getString('MessageConfirmRemoveNarrator', [narrator.name]),
      callback: (confirmed) => {
        if (confirmed) removeNarrator(narrator.id)
      },
      type: 'yesNo'
    })
  const editClick = (narrator: LibraryNarrator) => {
    setSelectedNarrator(narrator)
    setNewNarratorName(narrator.name)
  }
  const cancelEditClick = () => {
    setSelectedNarrator(null)
    setNewNarratorName(null)
  }
  const saveClick = () => {
    if (!selectedNarrator) return
    const name = newNarratorName?.trim() || ''
    setNewNarratorName(name)
    if (!name || name === selectedNarrator.name) return cancelEditClick()
    setBusy(true)
    api
      .patch<{ updated?: number }>(`/api/libraries/${currentLibraryId}/narrators/${selectedNarrator.id}`, { name })
      .then((data) => {
        toastUpdated(data)
        cancelEditClick()
        init()
      })
      .catch((error: unknown) => {
        console.error('Failed to updated narrator', error)
        toast.error(strings.ToastFailedToUpdate)
        setBusy(false)
      })
  }
  const removeNarrator = (id: string) => {
    setBusy(true)
    api
      .delete<{ updated?: number }>(`/api/libraries/${currentLibraryId}/narrators/${id}`)
      .then((data) => {
        toastUpdated(data)
        init()
      })
      .catch((error: unknown) => {
        console.error('Failed to remove narrator', error)
        toast.error(strings.ToastRemoveFailed)
        setBusy(false)
      })
  }

  const stop = (fn: () => void) => (e: MouseEvent) => {
    e.stopPropagation()
    fn()
  }

  return (
    <div className={`page relative ${streamLibraryItem ? 'streaming' : ''}`}>
      <BookShelfToolbar page="narrators" isHome />
      <div id="bookshelf" className="w-full h-full px-1 py-4 md:p-8 relative overflow-y-auto">
        <table className="tracksTable max-w-2xl mx-auto">
          <tbody>
            <tr>
              <th className="text-left">{strings.LabelName}</th>
              <th className="text-center w-24">{strings.LabelBooks}</th>
              {userCanUpdate && <th className="w-40" />}
            </tr>
            {narrators.map((narrator) => (
              <tr key={narrator.id}>
                <td>
                  {selectedNarrator?.id !== narrator.id ? (
                    <Link to="/library/$library/bookshelf/{-$id}" params={{ library: currentLibraryId } as never} search={{ filter: `narrators.${narrator.id}` } as never} className="text-sm md:text-base text-gray-100 hover:underline">
                      {narrator.name}
                    </Link>
                  ) : (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault()
                        saveClick()
                      }}
                    >
                      <TextInput value={newNarratorName} onChange={setNewNarratorName} />
                    </form>
                  )}
                </td>
                <td className="text-center w-24">
                  <Link to="/library/$library/bookshelf/{-$id}" params={{ library: currentLibraryId } as never} search={{ filter: `narrators.${narrator.id}` } as never} className="hover:underline">
                    {narrator.numBooks}
                  </Link>
                </td>
                {userCanUpdate && (
                  <td className="w-40">
                    <div className="flex justify-end items-center h-10">
                      {selectedNarrator?.id !== narrator.id ? (
                        <>
                          <IconBtn icon="edit" borderless size={8} iconFontSize="1.1rem" className="mx-1" onClick={() => editClick(narrator)} />
                          <IconBtn icon="delete" borderless size={8} iconFontSize="1.1rem" onClick={() => removeClick(narrator)} />
                        </>
                      ) : (
                        <>
                          <Btn color="bg-success" small className="mr-2" onClick={stop(saveClick)}>
                            {strings.ButtonSave}
                          </Btn>
                          <Btn small onClick={stop(cancelEditClick)}>
                            {strings.ButtonCancel}
                          </Btn>
                        </>
                      )}
                    </div>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {loading && (
        <div className="absolute top-0 left-0 w-full h-[calc(100%-40px)] mt-10 flex items-center justify-center bg-black/25">
          <LoadingIndicator />
        </div>
      )}
    </div>
  )
}
