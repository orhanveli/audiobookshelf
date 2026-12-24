import { useState } from 'react'
import { useStrings } from '@/lib/i18n'
import { CronExpressionBuilder } from '../../widgets/CronExpressionBuilder'
import { Checkbox } from '../../ui/Checkbox'
import type { LibraryTabProps } from './types'

/** Legacy `ScheduleScan.vue`: the auto-scan cron expression. */
export function ScheduleScan({ library, onUpdate, handleRef }: LibraryTabProps) {
  const strings = useStrings()
  const [cronExpression, setCronExpression] = useState<string | null>(library.settings.autoScanCronExpression)
  const [enableAutoScan, setEnableAutoScan] = useState(!!library.settings.autoScanCronExpression)

  const updatedCron = (expression: string | null) => onUpdate({ settings: { autoScanCronExpression: expression } })

  const toggle = (v: boolean) => {
    setEnableAutoScan(v)
    if (!v) updatedCron(null)
    else if (!cronExpression) {
      setCronExpression('0 0 * * 1')
      updatedCron('0 0 * * 1')
    }
  }

  return (
    <div className="w-full h-full px-1 md:px-4 py-1 mb-4">
      <div className="flex items-center justify-between mb-4">
        <p className="text-base md:text-xl font-semibold">{strings.HeaderScheduleLibraryScans}</p>
        <Checkbox value={enableAutoScan} onChange={toggle} label={strings.LabelEnable} medium checkboxBg="bg" labelClass="pl-2 text-base md:text-lg" />
      </div>
      {enableAutoScan ? (
        <CronExpressionBuilder
          ref={handleRef}
          value={cronExpression}
          onChange={(expression) => {
            setCronExpression(expression)
            updatedCron(expression)
          }}
        />
      ) : (
        <div>
          <p className="text-yellow-400 text-base">{strings.MessageScheduleLibraryScanNote}</p>
        </div>
      )}
    </div>
  )
}
