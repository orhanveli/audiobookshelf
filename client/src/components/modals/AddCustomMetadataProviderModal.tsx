import { useEffect, useState, type FormEvent } from 'react'
import { addCustomProvider } from '@/api/metadata-utils'
import type { CustomMetadataProvider } from '@/api/types/config-b'
import { ApiError } from '@/lib/http'
import { useStrings } from '@/lib/i18n'
import { toast } from '@/lib/toast'
import { Btn } from '../ui/Btn'
import { TextInputWithLabel } from '../ui/TextInputWithLabel'
import { Modal } from './Modal'

/** Legacy `modals/AddCustomMetadataProviderModal.vue` (book providers only, like legacy). */
export function AddCustomMetadataProviderModal({ open, onOpenChange, onAdded }: { open: boolean; onOpenChange: (open: boolean) => void; onAdded: (provider: CustomMetadataProvider) => void }) {
  const strings = useStrings()
  const [processing, setProcessing] = useState(false)
  const [name, setName] = useState('')
  const [url, setUrl] = useState('')
  const [authHeaderValue, setAuthHeaderValue] = useState('')

  useEffect(() => {
    if (!open) return
    setProcessing(false)
    setName('')
    setUrl('')
    setAuthHeaderValue('')
  }, [open])

  const submitForm = async (e: FormEvent) => {
    e.preventDefault()
    // Legacy `trim-whitespace` trimmed on blur, before submit.
    const newName = name.trim()
    const newUrl = url.trim()
    if (!newName || !newUrl) return void toast.error(strings.ToastProviderNameAndUrlRequired)

    setProcessing(true)
    try {
      const provider = await addCustomProvider({ name: newName, url: newUrl, mediaType: 'book', authHeaderValue })
      onAdded(provider)
      toast.success(strings.ToastProviderCreatedSuccess)
      onOpenChange(false)
    } catch (error) {
      const errorMsg = (error instanceof ApiError && error.data) || 'Unknown error'
      console.error('Failed to add provider', error)
      toast.error(strings.ToastProviderCreatedFailed + ': ' + String(errorMsg))
    } finally {
      setProcessing(false)
    }
  }

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      name="custom-metadata-provider"
      title={strings.HeaderAddCustomMetadataProvider}
      width={600}
      height="unset"
      processing={processing}
      outerContent={
        <div className="absolute top-0 left-0 p-5 w-2/3 overflow-hidden">
          <p className="text-3xl text-white truncate">{strings.HeaderAddCustomMetadataProvider}</p>
        </div>
      }
    >
      <form onSubmit={submitForm}>
        <div className="px-4 w-full flex items-center text-sm py-6 rounded-lg bg-bg shadow-lg border border-black-300 overflow-y-auto overflow-x-hidden" style={{ minHeight: '400px', maxHeight: '80vh' }}>
          <div className="w-full p-8">
            <div className="flex mb-2">
              <div className="w-3/4 p-1">
                <TextInputWithLabel value={name} onChange={setName} label={strings.LabelName} trimWhitespace />
              </div>
              <div className="w-1/4 p-1">
                <TextInputWithLabel value="Book" readonly label={strings.LabelMediaType} />
              </div>
            </div>
            <div className="w-full mb-2 p-1">
              <TextInputWithLabel value={url} onChange={setUrl} label="URL" trimWhitespace />
            </div>
            <div className="w-full mb-2 p-1">
              <TextInputWithLabel value={authHeaderValue} onChange={setAuthHeaderValue} label={strings.LabelProviderAuthorizationValue} type="password" />
            </div>
            <div className="flex px-1 pt-4">
              <div className="grow" />
              <Btn color="bg-success" type="submit">
                {strings.ButtonAdd}
              </Btn>
            </div>
          </div>
        </div>
      </form>
    </Modal>
  )
}
