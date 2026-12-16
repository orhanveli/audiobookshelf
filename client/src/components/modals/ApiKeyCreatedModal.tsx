import { getString, useStrings } from '@/lib/i18n'
import type { ApiKey } from '@/api/types/config'
import { Btn } from '../ui/Btn'
import { TextInput } from '../ui/TextInput'
import { Modal } from './Modal'

/**
 * Legacy `modals/ApiKeyCreatedModal.vue`: the new key's secret, shown once (it is only in the create response, never
 * fetched again) with a copy button. `persistent`: a backdrop click must not lose it.
 */
export function ApiKeyCreatedModal({ open, onOpenChange, apiKey }: { open: boolean; onOpenChange: (open: boolean) => void; apiKey: ApiKey | null }) {
  const strings = useStrings()
  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      name="api-key-created"
      title={strings.HeaderNewApiKey}
      width={800}
      height="unset"
      persistent
      outerContent={
        <div className="absolute top-0 left-0 p-5 w-2/3 overflow-hidden">
          <p className="text-3xl text-white truncate">{strings.HeaderNewApiKey}</p>
        </div>
      }
    >
      <div className="px-4 w-full text-sm py-6 rounded-lg bg-bg shadow-lg border border-black-300 overflow-y-auto overflow-x-hidden" style={{ minHeight: '200px', maxHeight: '80vh' }}>
        <div className="w-full p-8">
          <p className="text-lg text-white mb-4">{getString('LabelApiKeyCreated', [apiKey?.name || ''])}</p>
          <p className="text-lg text-white mb-4">{strings.LabelApiKeyCreatedDescription}</p>
          {/* Legacy shows no visible label; keep one for screen readers. */}
          <label className="sr-only" htmlFor="api-key-secret">
            API Key
          </label>
          <TextInput inputId="api-key-secret" value={apiKey?.apiKey || ''} readonly showCopy />
          <div className="flex justify-end mt-4">
            <Btn color="bg-primary" onClick={() => onOpenChange(false)}>
              {strings.ButtonClose}
            </Btn>
          </div>
        </div>
      </div>
    </Modal>
  )
}
