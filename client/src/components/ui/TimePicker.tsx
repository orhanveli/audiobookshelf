import { useEffect, useRef, useState } from 'react'
import { cn } from '@/lib/cn'
import { useClickOutside } from '@/lib/use-click-outside'

type DigitKey = 'hour2' | 'hour1' | 'hour0' | 'minute1' | 'minute0' | 'second1' | 'second0'
type Digits = Record<DigitKey, number>

/** Legacy `initDigits`: the digits of `value` seconds, three hour digits over 99 hours or when asked. */
function toDigits(value: string | number | null | undefined, showThreeDigitHour: boolean): { digits: Digits; isOver99Hours: boolean } {
  const totalSeconds = Math.round(!value || isNaN(Number(value)) ? 0 : Number(value))
  let minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds - minutes * 60
  const hours = Math.floor(minutes / 60)
  minutes -= hours * 60
  const two = (n: number): [number, number] => (n <= 9 ? [0, n] : [Number(String(n)[0]), Number(String(n)[1])])
  const [second1, second0] = two(seconds)
  const [minute1, minute0] = two(minutes)
  if (hours > 99) {
    const h = String(hours)
    return { digits: { hour2: Number(h[0]), hour1: Number(h[1]), hour0: Number(h[2]), minute1, minute0, second1, second0 }, isOver99Hours: true }
  }
  const [hour1, hour0] = two(hours)
  return { digits: { hour2: 0, hour1, hour0, minute1, minute0, second1, second0 }, isOver99Hours: showThreeDigitHour }
}

/** Legacy `ui/TimePicker.vue`: an `HH:MM:SS` field edited digit by digit with the keyboard; `onChange` gets seconds. */
export function TimePicker({ value, onChange, showThreeDigitHour = false, className }: { value: string | number | null | undefined; onChange: (seconds: number) => void; showThreeDigitHour?: boolean; className?: string }) {
  const [state, setState] = useState(() => toDigits(value, showThreeDigitHour))
  const [focusedDigit, setFocusedDigit] = useState<DigitKey | null>(null)
  const boxRef = useRef<HTMLDivElement>(null)
  const { digits, isOver99Hours } = state

  useEffect(() => setState(toDigits(value, showThreeDigitHour)), [value, showThreeDigitHour])
  useClickOutside(boxRef, () => setFocusedDigit(null))

  const digitDisplay: (DigitKey | ':')[] = isOver99Hours ? ['hour2', 'hour1', 'hour0', ':', 'minute1', 'minute0', ':', 'second1', 'second0'] : ['hour1', 'hour0', ':', 'minute1', 'minute0', ':', 'second1', 'second0']

  const updateDigits = (next: Digits) => {
    setState({ digits: next, isOver99Hours })
    let seconds = next.second0 + next.second1 * 10
    seconds += next.minute0 * 60 + next.minute1 * 600
    seconds += next.hour0 * 3600 + next.hour1 * 36000
    if (isOver99Hours) seconds += next.hour2 * 360000
    if (Number(value) !== seconds) onChange(seconds)
  }

  const shiftLeft = (d: DigitKey): DigitKey => {
    if (d.endsWith('2')) return d
    if (!d.endsWith('1')) return d.replace('0', '1') as DigitKey
    if (d.startsWith('second')) return 'minute0'
    if (d.startsWith('minute')) return 'hour0'
    if (isOver99Hours && d.startsWith('hour')) return 'hour2'
    return d
  }
  const shiftRight = (d: DigitKey): DigitKey => {
    if (d.endsWith('2')) return 'hour1'
    if (d.endsWith('1')) return d.replace('1', '0') as DigitKey
    if (d.startsWith('hour')) return 'minute1'
    if (d.startsWith('minute')) return 'second1'
    return d
  }

  const keydown = (evt: KeyboardEvent) => {
    const d = focusedDigit
    if (!d || !evt.key) return
    // Tens of minutes and seconds go 0-5; every other digit 0-9.
    const max = d.endsWith('1') && !d.startsWith('hour') ? 5 : 9
    const digit = Number(digits[d])
    if (evt.key === 'ArrowLeft') return setFocusedDigit(shiftLeft(d))
    if (evt.key === 'ArrowRight') return setFocusedDigit(shiftRight(d))
    if (evt.key === 'ArrowUp') return updateDigits({ ...digits, [d]: (digit + 1) % (max + 1) })
    if (evt.key === 'ArrowDown') return updateDigits({ ...digits, [d]: digit - 1 < 0 ? max : digit - 1 })
    if (evt.key === 'Enter' || evt.key === 'Escape' || evt.key === 'Tab') return setFocusedDigit(null)
    if (isNaN(Number(evt.key))) return // as legacy isNaN: a space types 0
    updateDigits({ ...digits, [d]: Math.min(Number(evt.key), max) })
    setFocusedDigit(shiftRight(d))
  }
  const keydownRef = useRef(keydown)
  keydownRef.current = keydown
  const listening = focusedDigit !== null
  useEffect(() => {
    if (!listening) return
    const listener = (e: KeyboardEvent) => keydownRef.current(e)
    window.addEventListener('keydown', listener)
    return () => window.removeEventListener('keydown', listener)
  }, [listening])

  return (
    <div tabIndex={0} data-testid="time-picker" className={cn('relative', className)} onFocus={(e) => e.target === e.currentTarget && setFocusedDigit('second0')}>
      <div ref={boxRef} className={cn('rounded-sm text-gray-200 border w-full px-3 py-2', focusedDigit ? 'bg-primary/50 border-gray-300' : 'bg-primary border-gray-600')} onClick={() => !focusedDigit && setFocusedDigit('second0')}>
        <div className="flex items-center">
          {digitDisplay.map((digit, index) =>
            digit === ':' ? (
              <div
                key={index}
                className="px-px"
                onClick={(e) => {
                  // Click colon select digit to right
                  e.stopPropagation()
                  setFocusedDigit(index >= 5 ? 'second1' : 'minute1')
                }}
              >
                :
              </div>
            ) : (
              <div
                key={index}
                data-digit={digit}
                className={cn('px-px', focusedDigit === digit && 'digit-focused bg-[#555]')}
                onClick={(e) => {
                  e.stopPropagation()
                  setFocusedDigit(digit)
                }}
              >
                {digits[digit]}
              </div>
            )
          )}
        </div>
      </div>
    </div>
  )
}
