import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { loadEmailSettings, loadUsers as fetchUsers, saveEReaderDevices, sendTestEmail, updateEmailSettings } from '@/api/emails'
import type { UserWithSession } from '@/api/types/config'
import type { EmailFields, EmailSettings, EReaderDevice } from '@/api/types/config-b'
import { SettingsContent } from '@/components/app/SettingsContent'
import { EReaderDeviceModal } from '@/components/modals/emails/EReaderDeviceModal'
import { Btn } from '@/components/ui/Btn'
import { IconBtn } from '@/components/ui/IconBtn'
import { LoadingIndicator } from '@/components/ui/LoadingIndicator'
import { TextInputWithLabel } from '@/components/ui/TextInputWithLabel'
import { ToggleSwitch } from '@/components/ui/ToggleSwitch'
import { Tooltip } from '@/components/ui/Tooltip'
import { ApiError } from '@/lib/http'
import { getString, useStrings } from '@/lib/i18n'
import { blurWithin } from '@/lib/item-edit'
import { toast } from '@/lib/toast'
import { useUiStore } from '@/stores/ui'

type Form = EmailFields & Record<string, unknown>
const initialForm: Form = { host: null, port: 465, secure: true, rejectUnauthorized: true, user: null, pass: null, testAddress: null, fromAddress: null }
const hasSpecificUsers = (devices: EReaderDevice[]) => devices.some((d) => d.availabilityOption === 'specificUsers')

/** Legacy `pages/config/email.vue`: SMTP settings and e-reader devices. Non-admins are redirected by the route. */
export function Page() {
  const strings = useStrings()
  const showConfirm = useUiStore((s) => s.showConfirm)
  const formRef = useRef<HTMLFormElement>(null)
  const [users, setUsers] = useState<UserWithSession[]>([])
  const usersRef = useRef(users)
  usersRef.current = users
  const [loading, setLoading] = useState(false)
  const [savingSettings, setSavingSettings] = useState(false)
  const [sendingTest, setSendingTest] = useState(false)
  const [deletingDeviceName, setDeletingDeviceName] = useState<string | null>(null)
  const [settings, setSettings] = useState<EmailSettings | null>(null)
  const [form, setForm] = useState<Form>(initialForm)
  const [selectedDevice, setSelectedDevice] = useState<EReaderDevice | null>(null)
  const [showDeviceModal, setShowDeviceModal] = useState(false)
  const devices = settings?.ereaderDevices || []
  const set = (patch: Partial<Form>) => setForm((f) => ({ ...f, ...patch }))

  // Legacy compares every key of the form (all of the loaded settings) except the device list.
  const hasUpdates = !settings || Object.keys(form).some((key) => key !== 'ereaderDevices' && form[key] !== settings[key])

  const loadUsers = useCallback(async () => {
    if (usersRef.current.length) return
    try {
      setUsers(await fetchUsers())
    } catch (error) {
      console.error('Failed', error)
      toast.error(getString('ToastFailedToLoadData'))
    }
  }, [])

  useEffect(() => {
    setLoading(true)
    loadEmailSettings()
      .then(async (data) => {
        if (hasSpecificUsers(data.settings.ereaderDevices)) await loadUsers()
        setSettings(data.settings)
        setForm({ ...data.settings })
      })
      .catch((error) => {
        console.error('Failed to get email settings', error)
        toast.error(strings.ToastFailedToLoadData)
      })
      .finally(() => setLoading(false))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const getAccessibleBy = (device: EReaderDevice) => {
    const option = device.availabilityOption
    if (option === 'userOrUp') return 'Users (excluding Guests)'
    if (option === 'guestOrUp') return 'Users (including Guests)'
    if (option === 'specificUsers') return (device.users ?? []).map((id) => users.find((u) => u.id === id)?.username).join(', ')
    return 'Admins Only'
  }

  const ereaderDevicesUpdated = (ereaderDevices: EReaderDevice[]) => {
    setSettings((s) => (s ? { ...s, ereaderDevices } : s))
    if (hasSpecificUsers(ereaderDevices)) void loadUsers()
  }

  const deleteDeviceClick = (device: EReaderDevice) =>
    showConfirm({
      message: getString('MessageConfirmDeleteDevice', [device.name]),
      type: 'yesNo',
      callback: async (confirmed) => {
        if (!confirmed) return
        setDeletingDeviceName(device.name)
        try {
          ereaderDevicesUpdated((await saveEReaderDevices(devices.filter((d) => d.name !== device.name))).ereaderDevices ?? [])
        } catch (error) {
          console.error('Failed to delete device', error)
          toast.error(strings.ToastRemoveFailed)
        } finally {
          setDeletingDeviceName(null)
        }
      }
    })

  const sendTestClick = async () => {
    setSendingTest(true)
    try {
      await sendTestEmail()
      toast.success(strings.ToastDeviceTestEmailSuccess)
    } catch (error) {
      console.error('Failed to send test email', error)
      toast.error((error instanceof ApiError && typeof error.data === 'string' && error.data) || strings.ToastDeviceTestEmailFailed)
    } finally {
      setSendingTest(false)
    }
  }

  const submitForm = async (e: FormEvent) => {
    e.preventDefault()
    blurWithin(formRef.current)
    const port = form.port ? Number(form.port) : form.port
    set({ port })
    const { host, secure, rejectUnauthorized, user, pass, testAddress, fromAddress } = form
    setSavingSettings(true)
    try {
      const data = await updateEmailSettings({ host, port, secure, rejectUnauthorized, user, pass, testAddress, fromAddress })
      setSettings(data.settings)
      setForm({ ...data.settings })
      toast.success(strings.ToastEmailSettingsUpdateSuccess)
    } catch (error) {
      console.error('Failed to update email settings', error)
      toast.error(strings.ToastFailedToUpdate)
    } finally {
      setSavingSettings(false)
    }
  }

  const openDevice = (device: EReaderDevice | null) => {
    setSelectedDevice(device)
    setShowDeviceModal(true)
  }

  return (
    <div>
      <SettingsContent
        headerText={strings.HeaderEmailSettings}
        description=""
        headerItems={
          <Tooltip html text={strings.LabelClickForMoreInfo} className="inline-flex ml-2">
            <a href="https://audiobookshelf.org/docs/documentation/libraries/book-library/ebooks" target="_blank" rel="noreferrer" className="inline-flex" aria-label={strings.LabelClickForMoreInfo}>
              <span className="material-symbols text-xl w-5 text-gray-200">help_outline</span>
            </a>
          </Tooltip>
        }
      >
        <form ref={formRef} onSubmit={submitForm}>
          <div className="flex items-center -mx-1 mb-2">
            <div className="w-full md:w-3/4 px-1">
              <TextInputWithLabel value={form.host} onChange={(host) => set({ host })} disabled={savingSettings} label={strings.LabelHost} />
            </div>
            <div className="w-full md:w-1/4 px-1">
              <TextInputWithLabel value={form.port} onChange={(port) => set({ port })} type="number" disabled={savingSettings} label={strings.LabelPort} />
            </div>
          </div>

          <div className="flex items-center mb-2 py-3">
            <div className="w-full md:w-1/2 px-1">
              <div className="flex items-center">
                <ToggleSwitch labeledBy="email-settings-secure" value={form.secure} onChange={(secure) => set({ secure })} disabled={savingSettings} />
                <Tooltip html text={strings.LabelEmailSettingsSecureHelp}>
                  <div className="pl-4 flex items-center">
                    <span id="email-settings-secure">{strings.LabelEmailSettingsSecure}</span>
                    <span className="material-symbols text-lg pl-1">info</span>
                  </div>
                </Tooltip>
              </div>
            </div>
            <div className="w-full md:w-1/2 px-1">
              <div className="flex items-center">
                <ToggleSwitch labeledBy="email-settings-reject-unauthorized" value={form.rejectUnauthorized} onChange={(rejectUnauthorized) => set({ rejectUnauthorized })} disabled={savingSettings} />
                <Tooltip html text={strings.LabelEmailSettingsRejectUnauthorizedHelp}>
                  <div className="pl-4 flex items-center">
                    <span id="email-settings-reject-unauthorized">{strings.LabelEmailSettingsRejectUnauthorized}</span>
                    <span className="material-symbols text-lg pl-1">info</span>
                  </div>
                </Tooltip>
              </div>
            </div>
          </div>

          <div className="flex items-center -mx-1 mb-2">
            <div className="w-full md:w-1/2 px-1">
              <TextInputWithLabel value={form.user} onChange={(user) => set({ user })} disabled={savingSettings} label={strings.LabelUsername} />
            </div>
            <div className="w-full md:w-1/2 px-1">
              <TextInputWithLabel value={form.pass} onChange={(pass) => set({ pass })} type="password" disabled={savingSettings} label={strings.LabelPassword} />
            </div>
          </div>

          <div className="flex items-center -mx-1 mb-2">
            <div className="w-full md:w-1/2 px-1">
              <TextInputWithLabel value={form.fromAddress} onChange={(fromAddress) => set({ fromAddress })} disabled={savingSettings} label={strings.LabelEmailSettingsFromAddress} />
            </div>
            <div className="w-full md:w-1/2 px-1">
              <TextInputWithLabel value={form.testAddress} onChange={(testAddress) => set({ testAddress })} disabled={savingSettings} label={strings.LabelEmailSettingsTestAddress} />
            </div>
          </div>

          <div className="flex items-center justify-between pt-4">
            {hasUpdates ? (
              <Btn disabled={savingSettings} type="button" onClick={() => settings && setForm({ ...settings })}>
                {strings.ButtonReset}
              </Btn>
            ) : (
              <Btn loading={sendingTest} disabled={savingSettings || !form.host} type="button" onClick={sendTestClick}>
                {strings.ButtonTest}
              </Btn>
            )}
            <Btn loading={savingSettings} disabled={!hasUpdates} type="submit">
              {strings.ButtonSave}
            </Btn>
          </div>
        </form>

        {loading && (
          <div className="absolute top-0 left-0 w-full h-full bg-black/25 flex items-center justify-center">
            <LoadingIndicator />
          </div>
        )}
      </SettingsContent>

      <SettingsContent
        headerText={strings.HeaderEreaderDevices}
        description={strings.MessageEreaderDevices}
        headerItems={
          <>
            <div className="grow" />
            <Btn color="bg-primary" small onClick={() => openDevice(null)}>
              {strings.ButtonAddDevice}
            </Btn>
          </>
        }
      >
        {devices.length ? (
          <table className="tracksTable mt-4">
            <tbody>
              <tr>
                <th className="text-left">{strings.LabelName}</th>
                <th className="text-left">{strings.LabelEmail}</th>
                <th className="text-left">{strings.LabelAccessibleBy}</th>
                <th className="w-40"></th>
              </tr>
              {devices.map((device) => (
                <tr key={device.name}>
                  <td>
                    <p className="text-sm md:text-base text-gray-100">{device.name}</p>
                  </td>
                  <td className="text-left">
                    <p className="text-sm md:text-base text-gray-100">{device.email}</p>
                  </td>
                  <td className="text-left">
                    <p className="text-sm md:text-base text-gray-100">{getAccessibleBy(device)}</p>
                  </td>
                  <td className="w-40">
                    <div className="flex justify-end items-center h-10">
                      <IconBtn icon="edit" borderless size={8} iconFontSize="1.1rem" disabled={deletingDeviceName === device.name} className="mx-1" onClick={() => openDevice(device)} />
                      <IconBtn icon="delete" borderless size={8} iconFontSize="1.1rem" disabled={deletingDeviceName === device.name} onClick={() => deleteDeviceClick(device)} />
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          !loading && (
            <div className="text-center py-4">
              <p className="text-lg text-gray-100">{strings.MessageNoDevices}</p>
            </div>
          )
        )}
      </SettingsContent>
      <EReaderDeviceModal open={showDeviceModal} onOpenChange={setShowDeviceModal} users={users} existingDevices={devices} ereaderDevice={selectedDevice} onUpdate={ereaderDevicesUpdated} loadUsers={loadUsers} />
    </div>
  )
}
