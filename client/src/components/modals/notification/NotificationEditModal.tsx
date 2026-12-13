import { useEffect, useRef, useState, type FormEvent } from 'react'
import { createNotification, updateNotification } from '@/api/notifications'
import type { AppNotification, NotificationData, NotificationForm, NotificationSettings } from '@/api/types/config-b'
import { useStrings, type StringKey } from '@/lib/i18n'
import { applyPendingString, blurWithin, pendingChipText } from '@/lib/item-edit'
import { toast } from '@/lib/toast'
import { Btn } from '../../ui/Btn'
import { Dropdown } from '../../ui/Dropdown'
import { MultiSelect } from '../../ui/MultiSelect'
import { TextareaWithLabel } from '../../ui/TextareaWithLabel'
import { TextInputWithLabel } from '../../ui/TextInputWithLabel'
import { ToggleSwitch } from '../../ui/ToggleSwitch'
import { Modal } from '../Modal'

const newForm = (): NotificationForm => ({ libraryId: null, eventName: 'onTest', urls: [], titleTemplate: '', bodyTemplate: '', enabled: true, type: null })

/** Legacy `modals/notification/NotificationEditModal.vue`. Payloads are not logged (Apprise URLs carry tokens). */
export function NotificationEditModal({ open, onOpenChange, notification, notificationData, onUpdate }: { open: boolean; onOpenChange: (open: boolean) => void; notification: AppNotification | null; notificationData: NotificationData | null; onUpdate: (settings: NotificationSettings) => void }) {
  const strings = useStrings()
  const [processing, setProcessing] = useState(false)
  const [form, setForm] = useState<NotificationForm>(newForm)
  const urlsWrapper = useRef<HTMLDivElement>(null)
  const formRef = useRef<HTMLFormElement>(null)
  const isNew = !notification
  const events = notificationData?.events ?? []
  const eventOptions = events.map((e) => ({ value: e.name, text: e.name, subtext: (e.descriptionKey && strings[e.descriptionKey as StringKey]) || e.description }))
  const selectedEventData = events.find((e) => e.name === form.eventName)
  const availableVariables = selectedEventData ? selectedEventData.variables || null : null
  const title = isNew ? strings.HeaderNotificationCreate : strings.HeaderNotificationUpdate

  const withEventDefaults = (f: NotificationForm): NotificationForm => {
    const event = events.find((e) => e.name === f.eventName)
    return event ? { ...f, titleTemplate: event.defaults.title || '', bodyTemplate: event.defaults.body || '' } : f
  }

  useEffect(() => {
    if (!open) return
    if (notification) {
      const { id, libraryId, eventName, urls, titleTemplate, bodyTemplate, enabled, type } = notification
      setForm({ id, libraryId, eventName, urls: [...urls], titleTemplate, bodyTemplate, enabled, type })
    } else {
      setForm(withEventDefaults(newForm()))
    }
    // Legacy re-initialised each time the modal was shown.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const submitForm = async (e: FormEvent) => {
    e.preventDefault()
    // Legacy `urlsInput.forceBlur()`: text typed but not yet a chip is added. Submit runs before the chip's blur timer, so the
    // "list changed since render" guard does not apply (equal args); applyPendingString dedupes if the timer commits too.
    const pending = pendingChipText(urlsWrapper, form.urls, form.urls)
    blurWithin(formRef.current)
    const payload = { ...form, urls: applyPendingString(form.urls, [], pending) }
    setForm(payload)
    if (!payload.urls.length) return void toast.error(strings.ToastAppriseUrlRequired)

    setProcessing(true)
    try {
      if (isNew) {
        onUpdate(await createNotification(payload))
      } else {
        onUpdate(await updateNotification(payload.id as string, payload))
        toast.success(strings.ToastNotificationUpdateSuccess)
      }
      onOpenChange(false)
    } catch (error) {
      console.error(isNew ? 'Failed to create notification' : 'Failed to update notification', error)
      toast.error(isNew ? strings.ToastNotificationCreateFailed : strings.ToastFailedToUpdate)
    } finally {
      setProcessing(false)
    }
  }

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      name="notification-edit"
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
            <Dropdown value={form.eventName} onChange={(eventName) => setForm((f) => withEventDefaults({ ...f, eventName }))} label={strings.LabelNotificationEvent} items={eventOptions} className="mb-4" />
            <div ref={urlsWrapper}>
              <MultiSelect value={form.urls} onChange={(urls) => setForm((f) => ({ ...f, urls }))} label={strings.LabelNotificationAppriseURL} className="mb-2" />
            </div>
            <TextInputWithLabel value={form.titleTemplate} onChange={(titleTemplate) => setForm((f) => ({ ...f, titleTemplate }))} label={strings.LabelNotificationTitleTemplate} className="mb-2" />
            <TextareaWithLabel value={form.bodyTemplate} onChange={(bodyTemplate) => setForm((f) => ({ ...f, bodyTemplate }))} label={strings.LabelNotificationBodyTemplate} rows={4} className="mb-2" />
            {availableVariables && (
              <p className="text-sm text-gray-300">
                <strong>{strings.LabelNotificationAvailableVariables}:</strong> {availableVariables.join(', ')}
              </p>
            )}
            <div className="flex items-center pt-4">
              <div className="flex items-center">
                <ToggleSwitch value={form.enabled} onChange={(enabled) => setForm((f) => ({ ...f, enabled }))} />
                <p className="text-lg pl-2">{strings.LabelEnable}</p>
              </div>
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
