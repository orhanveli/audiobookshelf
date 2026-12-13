import { useEffect, useRef, useState, type FormEvent } from 'react'
import { saveEReaderDevices } from '@/api/emails'
import type { UserWithSession } from '@/api/types/config'
import type { EReaderDevice } from '@/api/types/config-b'
import { useStrings } from '@/lib/i18n'
import { blurWithin } from '@/lib/item-edit'
import { toast } from '@/lib/toast'
import { Btn } from '../../ui/Btn'
import { Dropdown } from '../../ui/Dropdown'
import { MultiSelectDropdown } from '../../ui/MultiSelectDropdown'
import { TextInputWithLabel } from '../../ui/TextInputWithLabel'
import { Modal } from '../Modal'

interface DeviceForm {
  name: string
  email: string
  availabilityOption: string
  users: string[]
}

/** Legacy `modals/emails/EReaderDeviceModal.vue`: add or edit one device, saving the whole list. */
export function EReaderDeviceModal({ open, onOpenChange, existingDevices, ereaderDevice, users, loadUsers, onUpdate }: { open: boolean; onOpenChange: (open: boolean) => void; existingDevices: EReaderDevice[]; ereaderDevice: EReaderDevice | null; users: UserWithSession[]; loadUsers: () => Promise<void>; onUpdate: (devices: EReaderDevice[]) => void }) {
  const strings = useStrings()
  const formRef = useRef<HTMLFormElement>(null)
  const [processing, setProcessing] = useState(false)
  const [device, setDevice] = useState<DeviceForm>({ name: '', email: '', availabilityOption: 'adminOrUp', users: [] })
  const title = !ereaderDevice ? 'Create Device' : 'Update Device'
  const userAvailabilityOptions = [
    { text: strings.LabelAdminUsersOnly, value: 'adminOrUp' },
    { text: strings.LabelAllUsersExcludingGuests, value: 'userOrUp' },
    { text: strings.LabelAllUsersIncludingGuests, value: 'guestOrUp' },
    { text: strings.LabelSelectUsers, value: 'specificUsers' }
  ]
  const userOptions = users.map((u) => ({ text: u.username, value: u.id }))

  useEffect(() => {
    if (!open) return
    setDevice(ereaderDevice ? { name: ereaderDevice.name, email: ereaderDevice.email, availabilityOption: ereaderDevice.availabilityOption || 'adminOrUp', users: ereaderDevice.users || [] } : { name: '', email: '', availabilityOption: 'adminOrUp', users: [] })
    // Legacy re-initialised each time the modal was shown.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const availabilityOptionChanged = async (option: string) => {
    setDevice((d) => ({ ...d, availabilityOption: option }))
    if (option === 'specificUsers' && !users.length) {
      setProcessing(true)
      await loadUsers()
      setProcessing(false)
    }
  }

  const submit = async (ereaderDevices: EReaderDevice[], failedText: string, logText: string) => {
    setProcessing(true)
    try {
      onUpdate((await saveEReaderDevices(ereaderDevices)).ereaderDevices || [])
      onOpenChange(false)
    } catch (error) {
      console.error(logText, error)
      toast.error(failedText)
    } finally {
      setProcessing(false)
    }
  }

  const submitForm = (e: FormEvent) => {
    e.preventDefault()
    blurWithin(formRef.current)
    if (!device.name?.trim() || !device.email?.trim()) return void toast.error(strings.ToastNameEmailRequired)
    if (device.availabilityOption === 'specificUsers' && !device.users.length) return void toast.error(strings.ToastSelectAtLeastOneUser)
    const newDevice = { ...device, name: device.name.trim(), email: device.email.trim(), users: device.availabilityOption !== 'specificUsers' ? [] : device.users }
    setDevice(newDevice)

    if (!ereaderDevice) {
      if (existingDevices.some((d) => d.name === newDevice.name)) return void toast.error(strings.ToastDeviceNameAlreadyExists)
      void submit([...existingDevices, newDevice], strings.ToastDeviceAddFailed, 'Failed to add device')
    } else {
      if (ereaderDevice.name !== newDevice.name && existingDevices.some((d) => d.name === newDevice.name)) return void toast.error(strings.ToastDeviceNameAlreadyExists)
      void submit([...existingDevices.filter((d) => d.name !== ereaderDevice.name), newDevice], strings.ToastFailedToUpdate, 'Failed to update device')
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
            <div className="flex items-center -mx-1 mb-4">
              <div className="w-full md:w-1/2 px-1">
                <Dropdown value={device.availabilityOption} onChange={availabilityOptionChanged} label={strings.LabelDeviceIsAvailableTo} items={userAvailabilityOptions} />
              </div>
              <div className="w-full md:w-1/2 px-1">{device.availabilityOption === 'specificUsers' && <MultiSelectDropdown value={device.users} onChange={(v) => setDevice((d) => ({ ...d, users: v }))} label={strings.HeaderUsers} items={userOptions} />}</div>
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
