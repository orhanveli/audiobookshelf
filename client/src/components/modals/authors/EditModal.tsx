import { useState, type FormEvent } from 'react'
import { authorMatchPayload } from '@/api/bookshelf'
import { useCurrentLibrary } from '@/api/libraries'
import type { AuthorImageResult, AuthorMatchResult, AuthorUpdateResult } from '@/api/types/collections'
import type { Author } from '@/api/types/misc'
import { AuthorImage } from '@/components/covers/AuthorImage'
import { Btn } from '@/components/ui/Btn'
import { TextareaWithLabel } from '@/components/ui/TextareaWithLabel'
import { TextInput } from '@/components/ui/TextInput'
import { TextInputWithLabel } from '@/components/ui/TextInputWithLabel'
import { ApiError, api } from '@/lib/http'
import { supplant, useStrings } from '@/lib/i18n'
import { userCan } from '@/lib/permissions'
import { toast } from '@/lib/toast'
import { useSession } from '@/stores/session'
import { useUiStore } from '@/stores/ui'
import { Modal } from '../Modal'

const errorText = (error: unknown) => (error instanceof ApiError && typeof error.data === 'string' ? error.data : null)

/** Legacy `components/modals/authors/EditModal.vue`. Mounted once by GlobalModals; open with `openGlobalModal({ kind: 'editAuthor', author })`. */
export function EditModal() {
  const strings = useStrings()
  const slot = useUiStore((s) => s.modals.editAuthor)
  const userCanDelete = useSession((s) => userCan(s.user, 'delete'))
  const libraryProvider = useCurrentLibrary()?.provider || 'google'
  // Legacy kept `selectedAuthor` after closing and re-initialised only when a different author object came in.
  const [author, setAuthor] = useState<Author | null>(null)
  const [authorCopy, setAuthorCopy] = useState<Author | null>(null)
  const [imageUrl, setImageUrl] = useState('')
  const [processing, setProcessing] = useState(false)
  if (slot && slot.author !== author) {
    setAuthor(slot.author)
    setAuthorCopy({ ...slot.author })
    setImageUrl('')
  }

  const show = !!slot
  const authorId = author ? author.id : ''
  const close = () => useUiStore.getState().closeGlobalModal('editAuthor')
  const editCopy = (patch: Partial<Author>) => setAuthorCopy((c) => (c ? { ...c, ...patch } : c))

  const removeClick = () => {
    if (!author) return
    useUiStore.getState().showConfirm({
      message: supplant(strings.MessageConfirmRemoveAuthor, [author.name]),
      callback: (confirmed) => {
        if (!confirmed) return
        setProcessing(true)
        api
          .delete(`/api/authors/${authorId}`)
          .then(() => {
            toast.success(strings.ToastAuthorRemoveSuccess)
            close()
          })
          .catch((error: unknown) => {
            console.error('Failed to remove author', error)
            toast.error(strings.ToastRemoveFailed)
          })
          .finally(() => setProcessing(false))
      },
      type: 'yesNo'
    })
  }

  const submitForm = async (e: FormEvent) => {
    e.preventDefault()
    if (!author || !authorCopy) return
    const updatePayload: Partial<Pick<Author, 'name' | 'asin' | 'description'>> = {}
    for (const key of ['name', 'asin', 'description'] as const) {
      if (authorCopy[key] !== author[key]) Object.assign(updatePayload, { [key]: authorCopy[key] })
    }
    if (!Object.keys(updatePayload).length) {
      toast.info(strings.ToastNoUpdatesNecessary)
      return
    }
    setProcessing(true)
    const result = await api.patch<AuthorUpdateResult>(`/api/authors/${authorId}`, updatePayload).catch((error: unknown) => {
      console.error('Failed', error)
      toast.error(errorText(error) || strings.ToastFailedToUpdate)
      return null
    })
    if (result) {
      if (result.updated) {
        toast.success(strings.ToastAuthorUpdateSuccess)
        close()
      } else if (result.merged) {
        toast.success(strings.ToastAuthorUpdateMerged)
        close()
      } else toast.info(strings.ToastNoUpdatesNecessary)
    }
    setProcessing(false)
  }

  const removeCover = () => {
    setProcessing(true)
    api
      .delete<AuthorImageResult>(`/api/authors/${authorId}/image`)
      .then((data) => {
        toast.success(strings.ToastAuthorImageRemoveSuccess)
        editCopy({ updatedAt: data.author.updatedAt, imagePath: data.author.imagePath })
      })
      .catch((error: unknown) => {
        console.error('Failed', error)
        toast.error(strings.ToastRemoveFailed)
      })
      .finally(() => setProcessing(false))
  }

  const submitUploadCover = (e: FormEvent) => {
    e.preventDefault()
    if (!imageUrl?.startsWith('http:') && !imageUrl?.startsWith('https:')) {
      toast.error(strings.ToastInvalidImageUrl)
      return
    }
    setProcessing(true)
    api
      .post<AuthorImageResult>(`/api/authors/${authorId}/image`, { url: imageUrl })
      .then((data) => {
        setImageUrl('')
        toast.success(strings.ToastAuthorUpdateSuccess)
        editCopy({ updatedAt: data.author.updatedAt, imagePath: data.author.imagePath })
      })
      .catch((error: unknown) => {
        console.error('Failed', error)
        toast.error(errorText(error) || strings.ToastRemoveFailed)
      })
      .finally(() => setProcessing(false))
  }

  const searchAuthor = async () => {
    if (!authorCopy) return
    if (!authorCopy.name && !authorCopy.asin) {
      toast.error(strings.ToastNameRequired)
      return
    }
    setProcessing(true)
    const response = await api.post<AuthorMatchResult>(`/api/authors/${authorId}/match`, authorMatchPayload(authorCopy, libraryProvider)).catch((error: unknown) => {
      console.error('Failed', error)
      return null
    })
    if (!response) {
      toast.error(strings.ToastAuthorSearchNotFound)
    } else if (response.updated) {
      toast.success(response.author.imagePath ? strings.ToastAuthorUpdateSuccess : strings.ToastAuthorUpdateSuccessNoImageFound)
      setAuthorCopy({ ...response.author })
    } else {
      toast.info(strings.ToastNoUpdatesNecessary)
    }
    setProcessing(false)
  }

  return (
    <Modal
      open={show}
      onOpenChange={(open) => !open && close()}
      name="edit-author"
      width={800}
      height="unset"
      processing={processing}
      title={strings.HeaderUpdateAuthor}
      outerContent={
        <div className="absolute top-0 left-0 p-5 w-2/3 overflow-hidden">
          <p className="text-3xl text-white truncate">{strings.HeaderUpdateAuthor}</p>
        </div>
      }
    >
      {author && authorCopy && (
        <div className="p-4 w-full text-sm py-6 rounded-lg bg-bg shadow-lg border border-black-300 relative overflow-hidden" style={{ minHeight: '400px', maxHeight: '80vh' }}>
          <div className="flex">
            <div className="w-40 p-2">
              <div className="w-full h-45 relative">
                <AuthorImage author={authorCopy} />
                {userCanDelete && !processing && author.imagePath && (
                  <div className="absolute top-0 left-0 w-full h-full opacity-0 hover:opacity-100">
                    <span className="absolute top-2 right-2 material-symbols text-error transform hover:scale-125 transition-transform cursor-pointer text-lg" onClick={removeCover}>
                      delete
                    </span>
                  </div>
                )}
              </div>
            </div>
            <div className="grow">
              <form onSubmit={submitUploadCover} className="flex grow mb-2 p-2">
                <TextInput value={imageUrl} onChange={setImageUrl} placeholder={strings.LabelImageURLFromTheWeb} className="h-9 w-full" />
                <Btn color="bg-success" type="submit" paddingX={4} disabled={!imageUrl} className="ml-2 sm:ml-3 w-24 h-9">
                  {strings.ButtonSubmit}
                </Btn>
              </form>

              <form onSubmit={(e) => void submitForm(e)}>
                <div className="flex">
                  <div className="w-3/4 p-2">
                    <TextInputWithLabel value={authorCopy.name} onChange={(name) => editCopy({ name })} disabled={processing} label={strings.LabelName} />
                  </div>
                  <div className="grow p-2">
                    <TextInputWithLabel value={authorCopy.asin} onChange={(asin) => editCopy({ asin })} disabled={processing} label="ASIN" />
                  </div>
                </div>
                <div className="p-2">
                  <TextareaWithLabel value={authorCopy.description} onChange={(description) => editCopy({ description })} disabled={processing} label={strings.LabelDescription} rows={8} />
                </div>

                <div className="flex pt-2 px-2">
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
                  <Btn type="button" className="mx-2" onClick={() => void searchAuthor()}>
                    {strings.ButtonQuickMatch}
                  </Btn>
                  <Btn type="submit">{strings.ButtonSave}</Btn>
                </div>
              </form>
            </div>
          </div>
        </div>
      )}
    </Modal>
  )
}
