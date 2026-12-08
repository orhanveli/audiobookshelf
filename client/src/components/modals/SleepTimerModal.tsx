import { useState, type FormEvent } from 'react'
import { Constants } from '@/lib/constants'
import { secondsToTimestamp } from '@/lib/format'
import { getString, useStrings } from '@/lib/i18n'
import { Btn } from '../ui/Btn'
import { IconBtn } from '../ui/IconBtn'
import { TextInput } from '../ui/TextInput'
import { Modal } from './Modal'

export type SleepTimerType = (typeof Constants.SleepTimerTypes)[keyof typeof Constants.SleepTimerTypes]

export interface SleepTime {
  seconds: number
  timerType: SleepTimerType
  text?: string
}

export interface SleepTimerModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  timerSet: boolean
  timerType: SleepTimerType | null
  remaining: number
  hasChapters: boolean
  onSet: (time: SleepTime) => void
  onCancel: () => void
  onIncrement: (amount: number) => void
  onDecrement: (amount: number) => void
}

/** Legacy `modals/SleepTimerModal.vue`: preset and custom countdowns, end of chapter, and ±5m / ±30m while set. */
export function SleepTimerModal({ open, onOpenChange, timerSet, timerType, remaining, hasChapters, onSet, onCancel, onIncrement, onDecrement }: SleepTimerModalProps) {
  const strings = useStrings()
  const [customTime, setCustomTime] = useState<string>('')
  const { COUNTDOWN, CHAPTER } = Constants.SleepTimerTypes

  const sleepTimes: SleepTime[] = [
    { seconds: 60 * 5, text: getString('LabelTimeDurationXMinutes', ['5']), timerType: COUNTDOWN },
    { seconds: 60 * 15, text: getString('LabelTimeDurationXMinutes', ['15']), timerType: COUNTDOWN },
    { seconds: 60 * 20, text: getString('LabelTimeDurationXMinutes', ['20']), timerType: COUNTDOWN },
    { seconds: 60 * 30, text: getString('LabelTimeDurationXMinutes', ['30']), timerType: COUNTDOWN },
    { seconds: 60 * 45, text: getString('LabelTimeDurationXMinutes', ['45']), timerType: COUNTDOWN },
    { seconds: 60 * 60, text: getString('LabelTimeDurationXMinutes', ['60']), timerType: COUNTDOWN },
    { seconds: 60 * 90, text: getString('LabelTimeDurationXMinutes', ['90']), timerType: COUNTDOWN },
    { seconds: 60 * 120, text: getString('LabelTimeDurationXHours', ['2']), timerType: COUNTDOWN }
  ]
  if (hasChapters) sleepTimes.push({ seconds: -1, text: strings.LabelEndOfChapter, timerType: CHAPTER })

  const submitCustomTime = (e: FormEvent) => {
    e.preventDefault()
    if (!customTime || isNaN(Number(customTime)) || Number(customTime) <= 0) {
      setCustomTime('')
      return
    }
    onSet({ seconds: Math.round(Number(customTime) * 60), timerType: COUNTDOWN })
  }

  const decrement = (amount: number) => {
    if (amount > remaining) amount = remaining > 60 ? 60 : 5
    onDecrement(amount)
  }

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      name="sleep-timer"
      title={strings.HeaderSleepTimer}
      width={350}
      height="unset"
      outerContent={
        <div className="absolute top-0 left-0 p-5 w-2/3 overflow-hidden pointer-events-none">
          <p className="text-3xl text-white truncate pointer-events-none">{strings.HeaderSleepTimer}</p>
        </div>
      }
    >
      <div className="w-full rounded-lg bg-bg box-shadow-md overflow-y-auto overflow-x-hidden" style={{ maxHeight: '80vh' }}>
        <div className="w-full">
          {sleepTimes.map((time) => (
            <div key={time.text} className="flex items-center px-6 py-3 justify-center cursor-pointer hover:bg-primary/25 relative" onClick={() => onSet(time)}>
              <p className="text-lg text-center">{time.text}</p>
            </div>
          ))}
          <form className="flex items-center justify-center px-6 py-3" onSubmit={submitCustomTime}>
            <TextInput value={customTime} onChange={setCustomTime} type="number" step="any" min="0.1" placeholder={strings.LabelTimeInMinutes} className="w-48" />
            <Btn color="bg-success" type="submit" paddingX={0} className="h-9 w-18 flex items-center justify-center ml-1">
              {strings.ButtonSubmit}
            </Btn>
          </form>
        </div>
        {timerSet && (
          <div className="w-full p-4">
            <div className="mb-4 h-px w-full bg-white/10" />

            {timerType === COUNTDOWN && (
              <div className="mb-4 flex items-center justify-center space-x-4">
                <Btn paddingX={2} small disabled={remaining < 30 * 60} className="flex items-center h-9" onClick={() => decrement(30 * 60)}>
                  <span className="material-symbols text-lg">remove</span>
                  <span className="pl-1 text-sm">30m</span>
                </Btn>

                <IconBtn icon="remove" className="min-w-9" onClick={() => decrement(60 * 5)} />

                <p data-testid="sleep-timer-remaining" className="text-2xl font-mono">
                  {secondsToTimestamp(remaining)}
                </p>

                <IconBtn icon="add" className="min-w-9" onClick={() => onIncrement(60 * 5)} />

                <Btn paddingX={2} small className="flex items-center h-9" onClick={() => onIncrement(30 * 60)}>
                  <span className="material-symbols text-lg">add</span>
                  <span className="pl-1 text-sm">30m</span>
                </Btn>
              </div>
            )}
            <Btn className="w-full" onClick={onCancel}>
              {strings.ButtonCancel}
            </Btn>
          </div>
        )}
      </div>
    </Modal>
  )
}
