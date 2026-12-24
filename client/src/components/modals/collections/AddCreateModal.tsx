import { useQuery } from '@tanstack/react-query'
import { useEffect, useState, type FormEvent } from 'react'
import { libraryCollectionsQuery } from '@/api/collections'
import { useBookCoverAspectRatio } from '@/api/libraries'
import { queryClient } from '@/api/query-client'
import { Btn } from '@/components/ui/Btn'
import { TextInput } from '@/components/ui/TextInput'
import { Tooltip } from '@/components/ui/Tooltip'
import { ApiError, api } from '@/lib/http'
import { supplant, useStrings } from '@/lib/i18n'
import { toast } from '@/lib/toast'
import { useLibraryStore } from '@/stores/library'
import { useUiStore } from '@/stores/ui'
import { Modal } from '../Modal'
import { CollectionItem, type CollectionWithIncluded } from './CollectionItem'

/**
 * Legacy `components/modals/collections/AddCreateModal.vue`. Mounted once by GlobalModals; open with
 * `openGlobalModal({ kind: 'collections', libraryItem })` or, for the bookshelf selection, `{ kind: 'batchCollections' }`.
 */
export function AddCreateModal() {
  const strings = useStrings()
  const single = useUiStore((s) => s.modals.collections)
  const batch = useUiStore((s) => s.modals.batchCollections)
  const selectedMediaItems = useUiStore((s) => s.selectedMediaItems)
  const currentLibraryId = useLibraryStore((s) => s.currentLibraryId) ?? ''
  const bookCoverAspectRatio = useBookCoverAspectRatio()
  const { data: collections = [] } = useQuery({ ...libraryCollectionsQuery(currentLibraryId), enabled: false })
  const [newCollectionName, setNewCollectionName] = useState('')
  const [processing, setProcessing] = useState(false)

  const show = !!(single || batch)
  const isBatch = !!batch
  const selectedLibraryItem = isBatch ? null : (single?.libraryItem ?? null)
  const selectedLibraryItemId = selectedLibraryItem?.id ?? null
  const selectedBookIds = selectedMediaItems.map((i) => i.id)

  // Legacy `watch: show`: reload the list and clear the name on every open.
  useEffect(() => {
    if (!show) return
    setNewCollectionName('')
    setProcessing(true)
    queryClient
      .fetchQuery({ ...libraryCollectionsQuery(currentLibraryId), staleTime: 0 })
      .catch((error: unknown) => {
        console.error('Failed to get collections', error)
        toast.error(strings.ToastFailedToLoadData)
      })
      .finally(() => setProcessing(false))
  }, [show])

  const close = () => {
    const ui = useUiStore.getState()
    ui.closeGlobalModal('collections')
    ui.closeGlobalModal('batchCollections')
  }

  const title = isBatch ? supplant(strings.MessageItemsSelected, [selectedBookIds.length]) : selectedLibraryItem ? selectedLibraryItem.media.metadata.title || '' : ''

  const sortedCollections: CollectionWithIncluded[] = collections
    .map((c) => {
      let isBookIncluded: boolean
      if (isBatch) {
        // Only counts as added when every selected book is in the collection
        const collectionBookIds = c.books.map((b) => b.id)
        isBookIncluded = !selectedBookIds.find((id) => !collectionBookIds.includes(id))
      } else {
        isBookIncluded = !!c.books.find((b) => b.id === selectedLibraryItemId)
      }
      return { isBookIncluded, ...c }
    })
    .sort((a) => (a.isBookIncluded ? -1 : 1))

  const run = (request: Promise<unknown>, done: string, failLog: string, failToast: string) => {
    setProcessing(true)
    request
      .then((updatedCollection) => {
        console.log(done, updatedCollection)
        setProcessing(false)
      })
      .catch((error: unknown) => {
        console.error(failLog, error)
        toast.error(failToast)
        setProcessing(false)
      })
  }

  const removeFromCollection = (collection: CollectionWithIncluded) => {
    if (!selectedLibraryItemId && !selectedBookIds.length) return
    if (isBatch) run(api.post(`/api/collections/${collection.id}/batch/remove`, { books: selectedBookIds }), 'Books removed from collection', 'Failed to remove books from collection', strings.ToastRemoveFailed)
    else run(api.delete(`/api/collections/${collection.id}/book/${selectedLibraryItemId}`), 'Book removed from collection', 'Failed to remove book from collection', strings.ToastRemoveFailed)
  }

  const addToCollection = (collection: CollectionWithIncluded) => {
    if (!selectedLibraryItemId && !selectedBookIds.length) return
    if (isBatch) run(api.post(`/api/collections/${collection.id}/batch/add`, { books: selectedBookIds }), 'Books added to collection', 'Failed to add books to collection', strings.ToastCollectionItemsAddFailed)
    else if (selectedLibraryItemId) run(api.post(`/api/collections/${collection.id}/book`, { id: selectedLibraryItemId }), 'Book added to collection', 'Failed to add book to collection', strings.ToastCollectionItemsAddFailed)
  }

  const submitCreateCollection = (e: FormEvent) => {
    e.preventDefault()
    if (!newCollectionName || (!selectedLibraryItemId && !selectedBookIds.length)) return
    setProcessing(true)
    const books = isBatch ? selectedBookIds : [selectedLibraryItemId]
    api
      .post('/api/collections', { books, libraryId: currentLibraryId, name: newCollectionName })
      .then((data) => {
        console.log('New Collection Created', data)
        setProcessing(false)
        setNewCollectionName('')
      })
      .catch((error: unknown) => {
        console.error('Failed to create collection', error)
        const errMsg = error instanceof ApiError && typeof error.data === 'string' ? error.data : ''
        toast.error(errMsg)
        setProcessing(false)
      })
  }

  return (
    <Modal
      open={show}
      onOpenChange={(open) => !open && close()}
      name="collections"
      processing={processing}
      width={500}
      height="unset"
      ariaLabel={isBatch ? supplant(strings.LabelAddToCollectionBatch, [selectedBookIds.length]) : strings.LabelAddToCollection}
      outerContent={
        <div className="absolute top-0 left-0 p-5 w-2/3 overflow-hidden pointer-events-none">
          <p className="text-3xl text-white truncate">{title}</p>
        </div>
      }
    >
      <div className="w-full rounded-lg bg-bg box-shadow-md overflow-y-auto overflow-x-hidden" style={{ maxHeight: '80vh' }}>
        {show && (
          <div className="w-full h-full">
            <div className="py-4 px-4">{!isBatch ? <h1 className="text-2xl">{strings.LabelAddToCollection}</h1> : <h1 className="text-2xl">{supplant(strings.LabelAddToCollectionBatch, [selectedBookIds.length])}</h1>}</div>
            <div className="w-full overflow-y-auto overflow-x-hidden max-h-96">
              <div>
                {sortedCollections.map((collection) => (
                  <CollectionItem key={collection.id} collection={collection} bookCoverAspectRatio={bookCoverAspectRatio} className="list-complete-item" onAdd={addToCollection} onRemove={removeFromCollection} onClose={close} />
                ))}
              </div>
            </div>
            {!collections.length && (
              <div className="flex h-32 items-center justify-center text-center px-2">
                <div>
                  <p className="text-xl mb-2">{strings.MessageNoCollections}</p>
                  <div className="text-sm flex items-center justify-center text-gray-200">
                    <p>{strings.MessageBookshelfNoCollectionsHelp}</p>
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
            <form onSubmit={submitCreateCollection}>
              <div className="flex px-4 py-2 items-center text-center border-b border-white/10 text-white/80">
                <div className="grow px-2">
                  <TextInput value={newCollectionName} onChange={setNewCollectionName} placeholder={strings.PlaceholderNewCollection} className="w-full" />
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
