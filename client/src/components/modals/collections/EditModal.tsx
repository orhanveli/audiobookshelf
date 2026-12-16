import { useState, type FormEvent } from 'react'
import { useBookCoverAspectRatio } from '@/api/libraries'
import { CollectionCover } from '@/components/covers/CollectionCover'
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

/**
 * Legacy `components/modals/collections/EditModal.vue`. Mounted once by GlobalModals; open with
 * `openGlobalModal({ kind: 'editCollection', collection })`. Legacy's cover-image uploader view could never be shown
 * (`showImageUploader` was never set to true) and is not ported.
 */
export function EditModal() {
  const strings = useStrings()
  const slot = useUiStore((s) => s.modals.editCollection)
  const userCanDelete = useSession((s) => userCan(s.user, 'delete'))
  const bookCoverAspectRatio = useBookCoverAspectRatio()
  const [processing, setProcessing] = useState(false)
  const [newCollectionName, setNewCollectionName] = useState<string | null>(null)
  const [newCollectionDescription, setNewCollectionDescription] = useState<string | null>(null)

  const show = !!slot
  const collection = slot?.collection
  const collectionName = collection?.name
  const books = collection?.books || []

  // Legacy `watch: show`: init on every open, during render so no frame shows the previous open's values.
  const [wasShown, setWasShown] = useState(false)
  if (show !== wasShown) {
    setWasShown(show)
    if (show) {
      setNewCollectionName(collectionName ?? null)
      setNewCollectionDescription(collection?.description || '')
    }
  }

  const close = () => useUiStore.getState().closeGlobalModal('editCollection')

  const deleteCollection = () => {
    if (!collection) return
    setProcessing(true)
    api
      .delete(`/api/collections/${collection.id}`)
      .then(() => {
        close()
        toast.success(strings.ToastCollectionRemoveSuccess)
      })
      .catch((error: unknown) => {
        console.error('Failed to remove collection', error)
        toast.error(strings.ToastRemoveFailed)
      })
      .finally(() => setProcessing(false))
  }

  const removeClick = () => {
    useUiStore.getState().showConfirm({
      message: supplant(strings.MessageConfirmRemoveCollection, [collectionName]),
      callback: (confirmed) => {
        if (confirmed) deleteCollection()
      },
      type: 'yesNo'
    })
  }

  const submitForm = (e: FormEvent) => {
    e.preventDefault()
    if (!collection) return
    if (newCollectionName === collectionName && newCollectionDescription === collection.description) return
    if (!newCollectionName) {
      toast.error(strings.ToastNameRequired)
      return
    }
    setProcessing(true)
    api
      .patch(`/api/collections/${collection.id}`, { name: newCollectionName, description: newCollectionDescription || null })
      .then((updated) => {
        console.log('Collection Updated', updated)
        setProcessing(false)
        close()
        toast.success(strings.ToastCollectionUpdateSuccess)
      })
      .catch((error: unknown) => {
        console.error('Failed to update collection', error)
        setProcessing(false)
        toast.error(strings.ToastFailedToUpdate)
      })
  }

  return (
    <Modal
      open={show}
      onOpenChange={(open) => !open && close()}
      name="edit-collection"
      width={700}
      height="unset"
      processing={processing}
      title={strings.HeaderCollection}
      outerContent={
        <div className="absolute top-0 left-0 p-5 w-2/3 overflow-hidden">
          <p className="text-3xl text-white truncate">{strings.HeaderCollection}</p>
        </div>
      }
    >
      <div className="p-4 w-full text-sm py-6 rounded-lg bg-bg shadow-lg border border-black-300 relative overflow-hidden" style={{ minHeight: '400px', maxHeight: '80vh' }}>
        <form onSubmit={submitForm}>
          <div className="flex flex-wrap">
            <div className="w-full flex justify-center mb-2 md:w-auto md:mb-0 md:block">
              <CollectionCover bookItems={books} width={200} height={100 * bookCoverAspectRatio} bookCoverAspectRatio={bookCoverAspectRatio} />
            </div>
            <div className="grow px-4">
              <TextInputWithLabel value={newCollectionName} onChange={setNewCollectionName} label={strings.LabelName} className="mb-2" />
              <TextareaWithLabel value={newCollectionDescription} onChange={setNewCollectionDescription} label={strings.LabelDescription} />
            </div>
          </div>
          <div className="absolute bottom-0 left-0 right-0 w-full py-4 px-4 flex">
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
