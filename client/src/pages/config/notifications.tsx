import { useEffect, useRef, useState, type FormEvent } from 'react'
import { loadNotifications, updateNotificationSettings } from '@/api/notifications'
import type { AppNotification, NotificationData, NotificationSettings } from '@/api/types/config-b'
import { SettingsContent } from '@/components/app/SettingsContent'
import { NotificationCard } from '@/components/cards/NotificationCard'
import { NotificationEditModal } from '@/components/modals/notification/NotificationEditModal'
import { Btn } from '@/components/ui/Btn'
import { TextInput } from '@/components/ui/TextInput'
import { TextInputWithLabel } from '@/components/ui/TextInputWithLabel'
import { Tooltip } from '@/components/ui/Tooltip'
import { blurWithin } from '@/lib/item-edit'
import { useStrings } from '@/lib/i18n'
import { useSocketEvent } from '@/lib/socket'
import { toast } from '@/lib/toast'

/** Legacy `pages/config/notifications.vue`. Non-admins are redirected by the route. */
export function Page() {
  const strings = useStrings()
  const formRef = useRef<HTMLFormElement>(null)
  const [savingSettings, setSavingSettings] = useState(false)
  const [appriseApiUrl, setAppriseApiUrl] = useState<string | null>(null)
  const [maxNotificationQueue, setMaxNotificationQueue] = useState<string | number>(0)
  const [maxFailedAttempts, setMaxFailedAttempts] = useState<string | number>(0)
  const [notifications, setNotifications] = useState<AppNotification[]>([])
  const [notificationData, setNotificationData] = useState<NotificationData | null>(null)
  const [showEditModal, setShowEditModal] = useState(false)
  const [selectedNotification, setSelectedNotification] = useState<AppNotification | null>(null)

  const setNotificationSettings = (settings: NotificationSettings) => {
    setAppriseApiUrl(settings.appriseApiUrl)
    setMaxNotificationQueue(settings.maxNotificationQueue)
    setMaxFailedAttempts(settings.maxFailedAttempts)
    setNotifications(settings.notifications || [])
  }
  const updateSettings = (settings: NotificationSettings) => setNotifications(settings.notifications)

  useEffect(() => {
    loadNotifications()
      .then((res) => {
        setNotificationData(res.data)
        setNotificationSettings(res.settings)
      })
      .catch((error) => {
        console.error('Failed to get notification settings', error)
        toast.error(strings.ToastFailedToLoadData)
      })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useSocketEvent('notifications_updated', (settings) => setNotificationSettings(settings as unknown as NotificationSettings))

  const validateForm = () => {
    blurWithin(formRef.current)
    try {
      new URL(appriseApiUrl ?? 'null')
    } catch (error) {
      console.log('URL error', error)
      toast.error((error as Error).message)
      return false
    }
    if (isNaN(Number(maxNotificationQueue)) || Number(maxNotificationQueue) <= 0) {
      toast.error(strings.ToastNotificationQueueMaximum)
      return false
    }
    if (isNaN(Number(maxFailedAttempts)) || Number(maxFailedAttempts) <= 0) {
      toast.error(strings.ToastNotificationFailedMaximum)
      return false
    }
    return true
  }

  const submitForm = async (e: FormEvent) => {
    e.preventDefault()
    if (!validateForm()) return
    setSavingSettings(true)
    try {
      await updateNotificationSettings({ appriseApiUrl: appriseApiUrl || null, maxNotificationQueue: Number(maxNotificationQueue), maxFailedAttempts: Number(maxFailedAttempts) })
      toast.success(strings.ToastNotificationSettingsUpdateSuccess)
    } catch (error) {
      console.error('Failed to update notification settings', error)
      toast.error(strings.ToastFailedToUpdate)
    } finally {
      setSavingSettings(false)
    }
  }

  const openEditModal = (notification: AppNotification | null) => {
    setSelectedNotification(notification)
    setShowEditModal(true)
  }

  return (
    <div>
      <SettingsContent headerText={strings.HeaderAppriseNotificationSettings} description={strings.MessageAppriseDescription}>
        <form ref={formRef} onSubmit={submitForm}>
          <TextInputWithLabel value={appriseApiUrl} onChange={setAppriseApiUrl} disabled={savingSettings} label="Apprise API Url" className="mb-2" />

          <div className="flex items-center py-2">
            <TextInput type="number" value={maxNotificationQueue} onChange={setMaxNotificationQueue} noSpinner disabled={savingSettings} paddingX={1} textCenter className="w-10" />
            <Tooltip text={strings.LabelNotificationsMaxQueueSizeHelp} direction="right">
              <p className="pl-2 md:pl-4 text-base md:text-lg">
                {strings.LabelNotificationsMaxQueueSize}
                <span className="material-symbols icon-text ml-1">info</span>
              </p>
            </Tooltip>
          </div>
          <div className="flex items-center py-2">
            <TextInput type="number" value={maxFailedAttempts} onChange={setMaxFailedAttempts} noSpinner disabled={savingSettings} paddingX={1} textCenter className="w-10" />
            <Tooltip text={strings.LabelNotificationsMaxFailedAttemptsHelp} direction="right">
              <p className="pl-2 md:pl-4 text-base md:text-lg">
                {strings.LabelNotificationsMaxFailedAttempts}
                <span className="material-symbols icon-text ml-1">info</span>
              </p>
            </Tooltip>
          </div>

          <div className="flex items-center justify-end pt-4">
            <Btn loading={savingSettings} type="submit">
              {strings.ButtonSave}
            </Btn>
          </div>
        </form>

        <div className="w-full h-px bg-white/10 my-6" />

        <div className="flex items-center justify-between mb-6">
          <h2 className="text-xl font-semibold">{strings.HeaderNotifications}</h2>
          <Btn small color="bg-success" className="flex items-center" onClick={() => openEditModal(null)}>
            {strings.ButtonCreate} <span className="material-symbols text-lg pl-2">add</span>
          </Btn>
        </div>

        {!notifications.length && (
          <div className="flex justify-center text-center">
            <p className="text-lg text-gray-200">{strings.MessageNoNotifications}</p>
          </div>
        )}
        {notifications.map((notification) => (
          <NotificationCard key={notification.id} notification={notification} onUpdate={updateSettings} onEdit={openEditModal} />
        ))}
      </SettingsContent>
      <NotificationEditModal open={showEditModal} onOpenChange={setShowEditModal} notification={selectedNotification} notificationData={notificationData} onUpdate={updateSettings} />
    </div>
  )
}
