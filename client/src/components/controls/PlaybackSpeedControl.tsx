import { useRef, useState } from 'react'
import { cn } from '@/lib/cn'
import { useClickOutside } from '@/lib/use-click-outside'
import { IconBtn } from '../ui/IconBtn'

const MIN_SPEED = 0.5
const MAX_SPEED = 10
const rates = [0.5, 1, 1.2, 1.5, 2]

export interface PlaybackSpeedControlProps {
  value: number
  /** Every change (legacy `input`). */
  onChange: (rate: number) => void
  /** On close (any outside click too) when the rate differs from the one at mount or the last open (legacy `change`). */
  onCommit?: (rate: number) => void
  playbackRateIncrementDecrement?: number
  className?: string
}

/** Legacy `controls/PlaybackSpeedControl.vue`: the rate button and its preset / step menu above it. */
export function PlaybackSpeedControl({ value, onChange, onCommit, playbackRateIncrementDecrement = 0.1, className }: PlaybackSpeedControlProps) {
  const wrapperRef = useRef<HTMLDivElement>(null)
  const [showMenu, setShowMenuState] = useState(false)
  const [menuLeft, setMenuLeft] = useState(-96)
  const [arrowLeft, setArrowLeft] = useState(0)
  const openedWith = useRef(value)
  // The rate after the latest change, for closing in the same event as a preset click.
  const latest = useRef(value)
  latest.current = value

  const canIncrement = value + playbackRateIncrementDecrement <= MAX_SPEED
  const canDecrement = value - playbackRateIncrementDecrement >= MIN_SPEED
  const playbackRateDisplay = (() => {
    if (playbackRateIncrementDecrement == 0.05) return value.toFixed(2)
    // For 0.1 increment: Only show 2 decimal places if the playback rate is 2 decimals
    const numDecimals = String(value).split('.')[1]?.length || 0
    if (numDecimals <= 1) return value.toFixed(1)
    return value.toFixed(2)
  })()

  const change = (rate: number) => {
    latest.current = rate
    onChange(rate)
  }

  const updateMenuPositions = () => {
    if (!wrapperRef.current) return
    const boundingBox = wrapperRef.current.getBoundingClientRect()
    if (boundingBox.left + 110 > window.innerWidth - 10) {
      const left = window.innerWidth - 230 - boundingBox.left
      setMenuLeft(left)
      setArrowLeft(Math.abs(left) - 96)
    } else {
      setMenuLeft(-96)
      setArrowLeft(0)
    }
  }

  const setShowMenu = (val: boolean) => {
    if (val) {
      updateMenuPositions()
      openedWith.current = latest.current
    } else if (openedWith.current !== latest.current) {
      // Legacy never updated the opened-with rate here and re-sent the change on every later click (fixed, P4-R15).
      openedWith.current = latest.current
      onCommit?.(latest.current)
    }
    setShowMenuState(val)
  }

  // Legacy closes (and commits a changed rate) on every outside click, menu open or not.
  useClickOutside(wrapperRef, () => setShowMenu(false))

  const increment = () => {
    if (value + playbackRateIncrementDecrement > MAX_SPEED) return
    change(Number((value + playbackRateIncrementDecrement).toFixed(2)))
  }
  const decrement = () => {
    if (value - playbackRateIncrementDecrement < MIN_SPEED) return
    change(Number((value - playbackRateIncrementDecrement).toFixed(2)))
  }

  return (
    <div ref={wrapperRef} className={cn('relative ml-4 sm:ml-8', className)}>
      <div data-testid="playback-speed-toggle" className="flex items-center justify-center text-gray-300 cursor-pointer h-full" onMouseDown={(e) => e.preventDefault()} onMouseUp={(e) => e.preventDefault()} onClick={() => setShowMenu(true)}>
        <span className="text-gray-200 text-sm sm:text-base">
          {playbackRateDisplay}
          <span className="text-base">x</span>
        </span>
      </div>
      <div data-testid="playback-speed-menu" className="absolute -top-[5.5rem] z-20 bg-bg border-black-200 border shadow-xl rounded-lg" style={{ left: menuLeft + 'px', display: showMenu ? undefined : 'none' }}>
        <div className="absolute -bottom-1.5 right-0 w-full flex justify-center" style={{ left: arrowLeft + 'px' }}>
          <div className="arrow-down" />
        </div>
        <div className="flex items-center h-9 relative overflow-hidden rounded-lg" style={{ width: '220px' }}>
          {rates.map((rate) => (
            <div
              key={rate}
              data-testid="playback-speed-preset"
              className={cn('h-full border-black-300 w-11 cursor-pointer border rounded-xs', value === rate ? 'bg-black-100' : 'hover:bg-black/10')}
              style={{ minWidth: '44px', maxWidth: '44px' }}
              onClick={() => {
                change(rate)
                // Legacy closed on the next tick, after the new value reached the parent.
                setShowMenu(false)
              }}
            >
              <div className="w-full h-full flex justify-center items-center">
                <p className="text-xs text-center">
                  {rate}
                  <span className="text-sm">x</span>
                </p>
              </div>
            </div>
          ))}
        </div>
        <div className="w-full py-1 px-1">
          <div className="flex items-center justify-between">
            <IconBtn disabled={!canDecrement} icon="remove" onClick={decrement} />
            <p className="px-2 text-2xl sm:text-3xl">
              {playbackRateDisplay}
              <span className="text-2xl">x</span>
            </p>
            <IconBtn disabled={!canIncrement} icon="add" onClick={increment} />
          </div>
        </div>
      </div>
    </div>
  )
}
