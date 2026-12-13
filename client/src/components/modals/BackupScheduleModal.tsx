import { useEffect, useRef, useState } from 'react'
import { updateServerSettings } from '@/api/settings'
import { useStrings } from '@/lib/i18n'
import { Btn } from '../ui/Btn'
import { CronExpressionBuilder, type CronExpressionBuilderHandle } from '../widgets/CronExpressionBuilder'
import { Modal } from './Modal'

/** Legacy `modals/BackupScheduleModal.vue`: edits `backupSchedule` with the cron builder. */
export function BackupScheduleModal({ open, onOpenChange, cronExpression, onCronExpressionChange }: { open: boolean; onOpenChange: (open: boolean) => void; cronExpression: string; onCronExpressionChange: (expression: string) => void }) {
  const strings = useStrings()
  const [processing, setProcessing] = useState(false)
  const [newCronExpression, setNewCronExpression] = useState<string | null>(null)
  const builder = useRef<CronExpressionBuilderHandle>(null)
  const isUpdated = newCronExpression !== null && newCronExpression !== cronExpression

  useEffect(() => {
    if (open) setNewCronExpression(cronExpression)
    // Legacy re-initialised each time the modal was shown.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const submit = async () => {
    // If custom expression input is focused then unfocus it instead of submitting
    if (builder.current?.checkBlurExpressionInput()) return
    if (newCronExpression === null) return
    setProcessing(true)
    const result = await updateServerSettings({ backupSchedule: newCronExpression })
    setProcessing(false)
    if (result.error) return
    onOpenChange(false)
    onCronExpressionChange(newCronExpression)
  }

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      name="backup-scheduler"
      title={strings.HeaderSetBackupSchedule}
      width={700}
      height="unset"
      processing={processing}
      outerContent={
        <div className="absolute top-0 left-0 p-5 w-2/3 overflow-hidden">
          <p className="text-3xl text-white truncate">{strings.HeaderSetBackupSchedule}</p>
        </div>
      }
    >
      {open && newCronExpression && (
        <div className="p-4 w-full text-sm py-6 rounded-lg bg-bg shadow-lg border border-black-300 relative overflow-hidden" style={{ minHeight: '400px', maxHeight: '80vh' }}>
          <CronExpressionBuilder ref={builder} value={newCronExpression} onChange={setNewCronExpression} />

          <div className="flex items-center justify-end">
            <Btn disabled={!isUpdated} onClick={submit}>
              {isUpdated ? strings.ButtonSave : strings.MessageNoUpdatesWereNecessary}
            </Btn>
          </div>
        </div>
      )}
    </Modal>
  )
}
