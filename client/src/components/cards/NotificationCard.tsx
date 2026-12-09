import { useState } from 'react'
import { deleteNotification, fireTestEvent as fireTest, testNotification, updateNotification } from '@/api/notifications'
import type { AppNotification, NotificationSettings } from '@/api/types/config-b'
import { cn } from '@/lib/cn'
import { dateDistanceFromNow } from '@/lib/format'
import { ApiError } from '@/lib/http'
import { useStrings } from '@/lib/i18n'
import { toast } from '@/lib/toast'
import { useUiStore } from '@/stores/ui'
import { Btn } from '../ui/Btn'
import { IconBtn } from '../ui/IconBtn'

// Legacy `Failed: ${errorMsg}` || fallback: the template is never empty, so the fallback string never shows.
const failedText = (error: unknown) => `Failed: ${error instanceof ApiError ? String(error.data) : null}`

/** Legacy `cards/NotificationCard.vue`. */
export function NotificationCard({ notification, onUpdate, onEdit }: { notification: AppNotification; onUpdate: (settings: NotificationSettings) => void; onEdit: (notification: AppNotification) => void }) {
  const strings = useStrings()
  const showConfirm = useUiStore((s) => s.showConfirm)
  const [sendingTest, setSendingTest] = useState(false)
  const [enabling, setEnabling] = useState(false)
  const [testing, setTesting] = useState(false)
  const { eventName, lastFiredAt, lastAttemptFailed, numConsecutiveFailedAttempts } = notification

  const fireTestEvent = async (intentionallyFail: boolean) => {
    setTesting(true)
    try {
      await fireTest(intentionallyFail)
      toast.success(strings.ToastNotificationTestTriggerSuccess)
    } catch (error) {
      console.error('Failed', error)
      toast.error(failedText(error))
    } finally {
      setTesting(false)
    }
  }

  const sendTestClick = () =>
    showConfirm({
      message: strings.MessageConfirmNotificationTestTrigger,
      type: 'yesNo',
      callback: async (confirmed) => {
        if (!confirmed) return
        setSendingTest(true)
        try {
          await testNotification(notification.id)
          toast.success(strings.ToastNotificationTestTriggerSuccess)
        } catch (error) {
          console.error('Failed', error)
          toast.error(failedText(error))
        } finally {
          setSendingTest(false)
        }
      }
    })

  const enableNotification = async () => {
    setEnabling(true)
    try {
      onUpdate(await updateNotification(notification.id, { id: notification.id, enabled: true }))
    } catch (error) {
      console.error('Failed to update notification', error)
      toast.error(strings.ToastFailedToUpdate)
    } finally {
      setEnabling(false)
    }
  }

  const deleteNotificationClick = () =>
    showConfirm({
      message: strings.MessageConfirmDeleteNotification,
      type: 'yesNo',
      callback: async (confirmed) => {
        if (!confirmed) return
        try {
          onUpdate(await deleteNotification(notification.id))
        } catch (error) {
          console.error('Failed', error)
          toast.error(strings.ToastNotificationDeleteFailed)
        }
      }
    })

  return (
    <div className={cn('w-full border border-white/10 rounded-xl p-4 my-2', notification.enabled ? 'bg-primary/25' : 'bg-error/5')}>
      <div className="flex flex-wrap items-center">
        <p className="text-base md:text-lg font-semibold pr-4">{eventName}</p>
        <div className="grow" />
        {eventName === 'onTest' && notification.enabled ? (
          <>
            <Btn loading={testing} small className="mr-2" onClick={(e) => (e.stopPropagation(), fireTestEvent(false))}>
              {strings.ButtonFireOnTest}
            </Btn>
            <Btn loading={testing} small className="mr-2" color="bg-red-600" onClick={(e) => (e.stopPropagation(), fireTestEvent(true))}>
              {strings.ButtonFireAndFail}
            </Btn>
          </>
        ) : notification.enabled ? (
          <Btn loading={sendingTest} small className="mr-2" onClick={(e) => (e.stopPropagation(), sendTestClick())}>
            {strings.ButtonTest}
          </Btn>
        ) : (
          <Btn loading={enabling} small color="bg-success" className="mr-2" onClick={enableNotification}>
            {strings.ButtonEnable}
          </Btn>
        )}
        <IconBtn size={7} iconFontSize="1.1rem" icon="edit" className="mr-2" onClick={() => onEdit(notification)} />
        <IconBtn bgColor="bg-error" size={7} iconFontSize="1.2rem" icon="delete" onClick={deleteNotificationClick} />
      </div>
      <div className="pt-4">
        <p className="text-gray-300 text-xs md:text-sm mb-2">{notification.urls.join(', ')}</p>
        {lastFiredAt && lastAttemptFailed ? (
          <p className="text-red-300 text-xs">
            Last attempt failed {dateDistanceFromNow(lastFiredAt)} ({numConsecutiveFailedAttempts} attempt{numConsecutiveFailedAttempts === 1 ? '' : 's'})
          </p>
        ) : (
          lastFiredAt && <p className="text-gray-400 text-xs">Last fired {dateDistanceFromNow(lastFiredAt)}</p>
        )}
      </div>
    </div>
  )
}
