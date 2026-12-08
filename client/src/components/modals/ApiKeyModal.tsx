import { useEffect, useState, type FormEvent } from 'react'
import type { ApiKey, UserWithSession } from '@/api/types/config'
import { api, ApiError } from '@/lib/http'
import { useStrings } from '@/lib/i18n'
import { isRoot } from '@/lib/permissions'
import { toast } from '@/lib/toast'
import { useSession } from '@/stores/session'
import { Btn } from '../ui/Btn'
import { SelectInput } from '../ui/SelectInput'
import { TextInputWithLabel } from '../ui/TextInputWithLabel'
import { ToggleSwitch } from '../ui/ToggleSwitch'
import { Modal } from './Modal'

interface NewApiKey {
  name: string | null
  expiresIn?: string | null
  isActive: boolean
  userId: string | null
}

const errorText = (error: unknown): string => (error instanceof ApiError && typeof error.data === 'string' ? error.data : '')

/** Legacy `modals/ApiKeyModal.vue`: create a key (name, expiry, user) or edit its active flag and user. */
export function ApiKeyModal({ open, onOpenChange, apiKey, users, onCreated, onUpdated }: { open: boolean; onOpenChange: (open: boolean) => void; apiKey: ApiKey | null; users: UserWithSession[]; onCreated: (apiKey: ApiKey) => void; onUpdated: (apiKey: ApiKey) => void }) {
  const strings = useStrings()
  const currentUser = useSession((s) => s.user)
  const [processing, setProcessing] = useState(false)
  const [newApiKey, setNewApiKey] = useState<NewApiKey>({ name: null, expiresIn: null, isActive: true, userId: null })
  const isNew = !apiKey

  useEffect(() => {
    if (!open) return
    setNewApiKey(apiKey ? { name: apiKey.name, isActive: apiKey.isActive, userId: apiKey.userId } : { name: null, expiresIn: null, isActive: true, userId: null })
    // Legacy re-initialised each time the modal was shown.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  // Only show root user if the current user is root
  const userItems = users.filter((u) => u.type !== 'root' || isRoot(currentUser)).map((u) => ({ text: u.username, value: u.id, subtext: u.type }))
  const isExpired = !!apiKey?.expiresAt && new Date(apiKey.expiresAt).getTime() < Date.now()
  const title = isNew ? strings.HeaderNewApiKey : strings.HeaderUpdateApiKey

  const submitUpdateApiKey = async (existing: ApiKey, form: NewApiKey) => {
    if (form.isActive === existing.isActive && form.userId === existing.userId) {
      toast.info(strings.ToastNoUpdatesNecessary)
      return void onOpenChange(false)
    }
    setProcessing(true)
    try {
      const data = await api.patch<{ error?: string; apiKey: ApiKey }>(`/api/api-keys/${existing.id}`, { isActive: form.isActive, userId: form.userId })
      setProcessing(false)
      if (data.error) return void toast.error(`${strings.ToastFailedToUpdate}: ${data.error}`)
      onOpenChange(false)
      onUpdated(data.apiKey)
    } catch (error) {
      setProcessing(false)
      console.error('Failed to update apiKey', error)
      toast.error(errorText(error) || strings.ToastFailedToUpdate)
    }
  }

  const submitCreateApiKey = async (form: NewApiKey) => {
    const { expiresIn, ...rest } = form
    // `expiresIn` goes out as a number, like legacy's `parseInt`, and is left out when empty.
    const body = expiresIn ? { ...rest, expiresIn: parseInt(expiresIn) } : rest
    setProcessing(true)
    try {
      const data = await api.post<{ error?: string; apiKey: ApiKey }>('/api/api-keys', body)
      setProcessing(false)
      if (data.error) return void toast.error(strings.ToastFailedToCreate + ': ' + data.error)
      onOpenChange(false)
      onCreated(data.apiKey)
    } catch (error) {
      setProcessing(false)
      console.error('Failed to create apiKey', error)
      toast.error(errorText(error) || strings.ToastFailedToCreate)
    }
  }

  const submitForm = (e: FormEvent) => {
    e.preventDefault()
    // Legacy `v-model.trim` kept the model trimmed while the input still showed what was typed.
    const form: NewApiKey = { ...newApiKey, name: newApiKey.name?.trim() || null, expiresIn: newApiKey.expiresIn?.trim() }
    if (!form.name) return void toast.error(strings.ToastNameRequired)
    if (!form.userId) return void toast.error(strings.ToastNewApiKeyUserError)
    if (apiKey) void submitUpdateApiKey(apiKey, form)
    else void submitCreateApiKey(form)
  }

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      name="api-key"
      title={title}
      width={800}
      height="unset"
      processing={processing}
      outerContent={
        <div className="absolute top-0 left-0 p-5 w-2/3 overflow-hidden">
          <p className="text-3xl text-white truncate">{title}</p>
        </div>
      }
    >
      <form onSubmit={submitForm}>
        <div className="px-4 w-full text-sm py-6 rounded-lg bg-bg shadow-lg border border-black-300 overflow-y-auto overflow-x-hidden" style={{ minHeight: '400px', maxHeight: '80vh' }}>
          <div className="w-full p-8">
            <div className="flex py-2">
              <div className="w-1/2 px-2">
                <TextInputWithLabel value={newApiKey.name} readonly={!isNew} label={strings.LabelName} trimWhitespace onChange={(v) => setNewApiKey((k) => ({ ...k, name: v }))} />
              </div>
              {isNew && (
                <div className="w-1/2 px-2">
                  <TextInputWithLabel value={newApiKey.expiresIn} label={strings.LabelExpiresInSeconds} type="number" min={0} onChange={(v) => setNewApiKey((k) => ({ ...k, expiresIn: v }))} />
                </div>
              )}
            </div>
            <div className="flex items-center pt-4 pb-2 gap-2">
              <div className="flex items-center px-2">
                <p className="px-3 font-semibold" id="user-enabled-toggle">
                  {strings.LabelEnable}
                </p>
                <ToggleSwitch disabled={isExpired && !apiKey?.isActive} labeledBy="user-enabled-toggle" value={newApiKey.isActive} onChange={(v) => setNewApiKey((k) => ({ ...k, isActive: v }))} />
              </div>
              {isExpired && (
                <div className="px-2">
                  <p className="text-sm text-error">{strings.LabelExpired}</p>
                </div>
              )}
            </div>
            <div className="w-full border-t border-b border-black-200 py-4 px-3 mt-4">
              <p className="text-lg mb-2 font-semibold">{strings.LabelApiKeyUser}</p>
              <p className="text-sm mb-2 text-gray-400">{strings.LabelApiKeyUserDescription}</p>
              <SelectInput value={newApiKey.userId} disabled={isExpired && !apiKey?.isActive} items={userItems} placeholder={strings.LabelSelectUser} label={strings.LabelApiKeyUser} labelHidden onChange={(v) => setNewApiKey((k) => ({ ...k, userId: String(v) }))} />
            </div>
            <div className="flex pt-4 px-2">
              <div className="grow" />
              <Btn color="bg-success" type="submit">
                {strings.ButtonSubmit}
              </Btn>
            </div>
          </div>
        </div>
      </form>
    </Modal>
  )
}
