import { useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react'
import { getNextScheduledDate } from '@/lib/cron'
import { formatJsDate, formatJsDatetime } from '@/lib/format'
import { ApiError, api } from '@/lib/http'
import { useStrings } from '@/lib/i18n'
import { useSession } from '@/stores/session'
import { Dropdown } from '../ui/Dropdown'
import { MultiSelectDropdown } from '../ui/MultiSelectDropdown'
import { TextInput } from '../ui/TextInput'
import { TextInputWithLabel } from '../ui/TextInputWithLabel'
import { LoadingSpinner } from './LoadingSpinner'

/** Legacy `$refs.cronExpressionBuilder.checkBlurExpressionInput()`: blurs a focused advanced input (saving waits for its validation); true if it did. */
export interface CronExpressionBuilderHandle {
  checkBlurExpressionInput: () => boolean
}

/** The schedule fields; hour and minute keep the typed text like the legacy `v-model`. */
interface Schedule {
  interval: string
  hour: string | number
  minute: string | number
  weekdays: number[]
}

const emptySchedule: Schedule = { interval: 'custom', hour: 0, minute: 0, weekdays: [] }

const isBad = (v: string | number, max: number) => v === '' || isNaN(Number(v)) || Number(v) < 0 || Number(v) > max

/** Legacy `init()`: the schedule fields for an expression, or `advanced` for anything the fields cannot show. */
function parseSchedule(value: string | null | undefined, intervalValues: string[]): { schedule: Schedule; advanced: boolean } {
  if (!value) return { schedule: emptySchedule, advanced: false }
  const pieces = value.split(' ')
  if (pieces.length !== 5) {
    console.error('Invalid cron expression input', value)
    return { schedule: emptySchedule, advanced: false }
  }
  if (intervalValues.includes(value)) return { schedule: { ...emptySchedule, interval: value }, advanced: false }
  const isCustomCron = isNaN(Number(pieces[0])) || isNaN(Number(pieces[1])) || pieces[2] !== '*' || pieces[3] !== '*' || (pieces[4] !== '*' && pieces[4].split(',').some((num) => isNaN(Number(num))))
  if (isCustomCron) return { schedule: emptySchedule, advanced: true }
  return {
    schedule: {
      interval: pieces[4] === '*' ? 'daily' : 'custom',
      weekdays: pieces[4] === '*' ? [0, 1, 2, 3, 4, 5, 6] : pieces[4].split(',').map((num) => Number(num)),
      hour: pieces[1],
      minute: pieces[0]
    },
    advanced: false
  }
}

/** Legacy `updateCron()`: the expression for the schedule fields, `null` while they are incomplete or invalid. */
function buildCron(s: Schedule): string | null {
  if (s.interval === 'custom') {
    if (isBad(s.minute, 59) || isBad(s.hour, 23) || !s.weekdays.length) return null
    const daysOfWeekPiece = s.weekdays.length === 7 ? '*' : s.weekdays.slice().sort().join(',')
    return `${s.minute} ${s.hour} * * ${daysOfWeekPiece}`
  }
  if (s.interval === 'daily') {
    if (isBad(s.minute, 59) || isBad(s.hour, 23)) return null
    return `${s.minute} ${s.hour} * * *`
  }
  return s.interval
}

/** Legacy `minuteBlur` / `hourBlur`. */
function clamp(v: string | number, max: number): number {
  if (v === '' || v === null || isNaN(Number(v)) || Number(v) < 0) return 0
  return Number(v) > max ? max : Number(v)
}

/** Legacy `widgets/CronExpressionBuilder.vue`. */
export function CronExpressionBuilder({ value, onChange, ref }: { value: string | null | undefined; onChange: (expression: string) => void; ref?: Ref<CronExpressionBuilderHandle> }) {
  const strings = useStrings()
  const serverSettings = useSession((s) => s.serverSettings)
  const [schedule, setSchedule] = useState<Schedule>(emptySchedule)
  const [showAdvancedView, setShowAdvancedView] = useState(false)
  const [cronExpression, setCronExpression] = useState<string | null>('0 0 * * *')
  const [customCronExpression, setCustomCronExpression] = useState<string>('0 0 * * *')
  const [customCronError, setCustomCronError] = useState('')
  const [isValidating, setIsValidating] = useState(false)
  const [validatedCron, setValidatedCron] = useState<string | null>(null)
  const [isValid, setIsValid] = useState(true)
  const customInputRef = useRef<HTMLInputElement>(null)

  const intervalOptions = [
    { text: strings.LabelIntervalCustomDailyWeekly, value: 'custom' },
    { text: strings.LabelIntervalEveryDay, value: 'daily' },
    { text: strings.LabelIntervalEvery12Hours, value: '0 */12 * * *' },
    { text: strings.LabelIntervalEvery6Hours, value: '0 */6 * * *' },
    { text: strings.LabelIntervalEvery2Hours, value: '0 */2 * * *' },
    { text: strings.LabelIntervalEveryHour, value: '0 * * * *' },
    { text: strings.LabelIntervalEvery30Minutes, value: '*/30 * * * *' },
    { text: strings.LabelIntervalEvery15Minutes, value: '*/15 * * * *' }
  ]
  const weekdays = [0, 1, 2, 3, 4, 5, 6].map((day) => ({ text: formatJsDate(new Date(2023, 0, day + 1), 'EEEE'), value: day }))
  const intervalValues = intervalOptions.map((o) => o.value).join('\n')

  useEffect(() => {
    const { schedule: parsed, advanced } = parseSchedule(value, intervalValues.split('\n'))
    setSchedule(parsed)
    if (advanced) setShowAdvancedView(true)
    if (value && value.split(' ').length === 5) {
      setCronExpression(value)
      setCustomCronExpression(value)
    }
  }, [value, intervalValues])

  useImperativeHandle(ref, () => ({
    checkBlurExpressionInput: () => {
      if (!showAdvancedView || !customInputRef.current) return false
      if (document.activeElement === customInputRef.current) {
        customInputRef.current.blur()
        return true
      }
      return false
    }
  }))

  const updateCron = (next: Schedule) => {
    const expression = buildCron(next)
    // Legacy sorted the weekdays in place once they made a valid expression.
    setSchedule(expression !== null && next.interval === 'custom' ? { ...next, weekdays: [...next.weekdays].sort() } : next)
    setCronExpression(expression)
    if (expression === null) return
    setCustomCronExpression(expression)
    setValidatedCron(expression)
    setIsValid(true)
    setCustomCronError('')
    onChange(expression)
  }

  const validateCron = async (expression: string): Promise<{ isValid: boolean; error?: string }> => {
    setIsValidating(true)
    try {
      await api.post('/api/validate-cron', { expression })
      return { isValid: true }
    } catch (error) {
      console.error('Invalid cron', error)
      const errMsg = error instanceof ApiError && typeof error.data === 'string' ? error.data : ''
      return { isValid: false, error: errMsg || 'Invalid cron expression' }
    } finally {
      setIsValidating(false)
    }
  }

  const cronExpressionBlur = async () => {
    setCustomCronError('')
    if (!customCronExpression || customCronExpression.split(' ').length !== 5) {
      setCustomCronError('Invalid cron expression')
      setIsValid(false)
      return
    }
    let expression = cronExpression
    if (customCronExpression !== cronExpression) {
      setSchedule((s) => ({ ...s, weekdays: [], hour: 0, minute: 0 }))
      expression = customCronExpression
      setCronExpression(expression)
    }
    let valid = isValid
    if (!validatedCron || validatedCron !== expression) {
      const validation = await validateCron(customCronExpression)
      valid = validation.isValid
      setIsValid(valid)
      setValidatedCron(expression)
      setCustomCronError(validation.error || '')
    }
    if (valid && expression) onChange(expression)
  }

  const nextRun = cronExpression ? formatJsDatetime(getNextScheduledDate(cronExpression), serverSettings?.dateFormat ?? undefined, serverSettings?.timeFormat ?? undefined) || '' : ''

  const showTimeFields = (schedule.weekdays.length > 0 && schedule.interval === 'custom') || schedule.interval === 'daily'
  let description = null
  if (showTimeFields) {
    if (isBad(schedule.hour, 23)) {
      description = <span className="text-error">Invalid hour must be 0-23 | {String(Number(schedule.hour) < 0 || Number(schedule.hour) > 23)}</span>
    } else if (isBad(schedule.minute, 59)) {
      description = <span className="text-error">Invalid minute must be 0-59</span>
    } else {
      const weekdayTexts = schedule.weekdays.length === 7 || schedule.interval === 'daily' ? 'day' : schedule.weekdays.map((weekday) => weekdays.find((w) => w.value === weekday)?.text).join(', ')
      description = (
        <>
          Run every <span className="font-bold text-white">{weekdayTexts}</span> at{' '}
          <span className="font-bold text-white">
            {schedule.hour.toString()}:{schedule.minute.toString().padStart(2, '0')}
          </span>
        </>
      )
    }
  }

  const tabClass = (active: boolean) => (active ? 'text-white bg-bg hover:bg-bg/60 border-b-bg' : 'text-gray-400 hover:text-gray-300 bg-primary/70 hover:bg-primary/60')

  return (
    <div className="w-full py-2">
      <div className="flex -mb-px">
        <div className={`w-1/2 h-8 rounded-tl-md relative border border-black-200 flex items-center justify-center cursor-pointer ${tabClass(!showAdvancedView)}`} onClick={() => setShowAdvancedView(false)}>
          <p className="text-sm">{strings.HeaderSchedule}</p>
        </div>
        <div className={`w-1/2 h-8 rounded-tr-md relative border border-black-200 flex items-center justify-center -ml-px cursor-pointer ${tabClass(showAdvancedView)}`} onClick={() => setShowAdvancedView(true)}>
          <p className="text-sm">{strings.HeaderAdvanced}</p>
        </div>
      </div>
      <div className="px-2 py-4 md:p-4 border border-black-200 rounded-b-md mr-px" style={{ minHeight: '280px' }}>
        {!showAdvancedView ? (
          <>
            <Dropdown value={schedule.interval} onChange={(interval) => updateCron({ ...schedule, interval })} label={strings.LabelInterval} items={intervalOptions} className="mb-2" />
            {schedule.interval === 'custom' && <MultiSelectDropdown value={schedule.weekdays} onChange={(weekdays) => updateCron({ ...schedule, weekdays })} label={strings.LabelWeekdaysToRun} items={weekdays} />}
            {showTimeFields && (
              <div className="flex items-center py-2">
                <TextInputWithLabel value={schedule.hour} onChange={(hour) => updateCron({ ...schedule, hour })} onBlur={() => updateCron({ ...schedule, hour: clamp(schedule.hour, 23) })} type="number" label={strings.LabelHour} className="max-w-20" />
                <p className="text-xl px-2 mt-4">:</p>
                <TextInputWithLabel value={schedule.minute} onChange={(minute) => updateCron({ ...schedule, minute })} onBlur={() => updateCron({ ...schedule, minute: clamp(schedule.minute, 59) })} type="number" label={strings.LabelMinute} className="max-w-20" />
              </div>
            )}
            {description && (
              <div className="w-full bg-primary/75 rounded-xl p-2 md:p-4 text-center mt-2">
                <p className="text-base md:text-lg text-gray-200">{description}</p>
              </div>
            )}
          </>
        ) : (
          <>
            <p className="px-1 text-sm font-semibold">{strings.LabelCronExpression}</p>
            <TextInput ref={customInputRef} value={customCronExpression} onChange={setCustomCronExpression} onBlur={() => void cronExpressionBlur()} paddingY={2} textCenter className="w-full text-2xl md:text-4xl -tracking-widest mb-4 font-mono" />
            <div className="flex items-center justify-center">
              {isValidating ? <LoadingSpinner className="mr-2" /> : <span className={`material-symbols mr-2 text-xl ${isValid ? 'text-success' : 'text-error'}`}>{isValid ? 'check_circle_outline' : 'error_outline'}</span>}
              {isValidating ? <p className="text-gray-300 text-base md:text-lg text-center">{strings.MessageCheckingCron}</p> : customCronError ? <p className="text-error text-base md:text-lg text-center">{customCronError}</p> : <p className="text-success text-base md:text-lg text-center">{strings.MessageValidCronExpression}</p>}
            </div>
          </>
        )}
        {cronExpression && isValid && (
          <div className="flex items-center justify-center text-yellow-400 mt-2">
            <span className="material-symbols mr-2 text-xl">event</span>
            <p>
              {strings.LabelNextScheduledRun}: {nextRun}
            </p>
          </div>
        )}
      </div>
    </div>
  )
}
