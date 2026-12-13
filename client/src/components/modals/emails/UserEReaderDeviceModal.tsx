import { useEffect, useRef, useState, type FormEvent } from 'react'
import type { EReaderDevice } from '@/api/types/user'
import { ApiError, api } from '@/lib/http'
import { useStrings } from '@/lib/i18n'
import { blurWithin } from '@/lib/item-edit'
import { toast } from '@/lib/toast'
import { useSession } from '@/stores/session'
import { Btn } from '../../ui/Btn'
import { TextInputWithLabel } from '../../ui/TextInputWithLabel'
import { Modal } from '../Modal'

const isDuplicateError = (error: unknown) => error instanceof ApiError && typeof error.data === 'string' && error.data.toLowerCase().includes('duplicate')

/**
 * Legacy `modals/emails/UserEReaderDeviceModal.vue`: a user adds or edits one of their own devices (available to that
 * user only) and saves their whole list with `POST /api/me/ereader-devices`.
 */
export function UserEReaderDeviceModal({ open, onOpenChange, existingDevices, ereaderDevice, onUpdate }: { open: boolean; onOpenChange: (open: boolean) => void; existingDevices: EReaderDevice[]; ereaderDevice: EReaderDevice | null; onUpdate: (devices: EReaderDevice[]) => void }) {
  const strings = useStrings()
  const userId = useSession((s) => s.user?.id ?? '')
  const formRef = useRef<HTMLFormElement>(null)
  const [processing, setProcessing] = useState(false)
  const [device, setDevice] = useState<EReaderDevice>({ name: '', email: '', availabilityOption: 'specificUsers', users: [] })
  const title = !ereaderDevice ? 'Create Device' : 'Update Device'

  useEffect(() => {
    if (!open) return
    setDevice(ereaderDevice ? { name: ereaderDevice.name, email: ereaderDevice.email, availabilityOption: ereaderDevice.availabilityOption || 'specificUsers', users: ereaderDevice.users || [userId] } : { name: '', email: '', availabilityOption: 'specificUsers', users: [userId] })
    // Legacy re-initialised each time the modal was shown.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const submit = async (ereaderDevices: EReaderDevice[], logText: string) => {
    setProcessing(true)
    try {
      const data = await api.post<{ ereaderDevices?: EReaderDevice[] }>('/api/me/ereader-devices', { ereaderDevices })
      onUpdate(data.ereaderDevices || [])
      onOpenChange(false)
    } catch (error) {
      console.error(logText, error)
      toast.error(isDuplicateError(error) ? strings.ToastDeviceNameAlreadyExists : strings.ToastDeviceAddFailed)
    } finally {
      setProcessing(false)
    }
  }

  const submitForm = (e: FormEvent) => {
    e.preventDefault()
    blurWithin(formRef.current)
    if (!device.name?.trim() || !device.email?.trim()) return void toast.error(strings.ToastNameEmailRequired)
    const newDevice = { ...device, name: device.name.trim(), email: device.email.trim() }
    setDevice(newDevice)

    // Only catches duplicate names for the current user; duplicates with other users are caught on the server
    if (!ereaderDevice) {
      if (existingDevices.some((d) => d.name === newDevice.name)) return void toast.error(strings.ToastDeviceNameAlreadyExists)
      void submit([...existingDevices, newDevice], 'Failed to add device')
    } else {
      if (ereaderDevice.name !== newDevice.name && existingDevices.some((d) => d.name === newDevice.name)) return void toast.error(strings.ToastDeviceNameAlreadyExists)
      void submit([...existingDevices.filter((d) => d.name !== ereaderDevice.name), newDevice], 'Failed to update device')
    }
  }

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      name="ereader-device-edit"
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
      <form ref={formRef} onSubmit={submitForm}>
        <div className="w-full text-sm rounded-lg bg-bg shadow-lg border border-black-300">
          <div className="w-full px-3 py-5 md:p-12">
            <div className="flex items-center -mx-1 mb-4">
              <div className="w-full md:w-1/2 px-1">
                <TextInputWithLabel value={device.name} onChange={(name) => setDevice((d) => ({ ...d, name }))} disabled={processing} label={strings.LabelName} />
              </div>
              <div className="w-full md:w-1/2 px-1">
                <TextInputWithLabel value={device.email} onChange={(email) => setDevice((d) => ({ ...d, email }))} disabled={processing} label={strings.LabelEmail} />
              </div>
            </div>

            <div className="flex items-center pt-4">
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
