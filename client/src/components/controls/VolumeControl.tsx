import { forwardRef, useEffect, useImperativeHandle, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react'
import { cn } from '@/lib/cn'
import { useStrings } from '@/lib/i18n'
import { useClickOutside } from '@/lib/use-click-outside'

const trackHeight = 112 - 20

export interface VolumeControlProps {
  value: number
  onChange: (volume: number) => void
  className?: string
}

/** `PlayerUi` calls it for the M hotkey (legacy `$refs.volumeControl.toggleMute`). */
export interface VolumeControlHandle {
  toggleMute(): void
}

const clamp = (v: number) => Math.min(Math.max(v, 0), 1)

/** Legacy `controls/VolumeControl.vue`: mute toggle, a vertical slider on hover, wheel steps; the volume is kept in localStorage `volume`. */
export const VolumeControl = forwardRef<VolumeControlHandle, VolumeControlProps>(function VolumeControl({ value, onChange, className }, ref) {
  const strings = useStrings()
  const wrapperRef = useRef<HTMLDivElement>(null)
  const [isOpen, setIsOpen] = useState(false)
  const [isDragging, setIsDragging] = useState(false)
  const state = useRef({ value, isHovering: false, isDragging: false, posY: 0, lastValue: 0.5, isMute: value === 0, openTimeout: undefined as ReturnType<typeof setTimeout> | undefined })
  state.current.value = value
  state.current.isDragging = isDragging
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange

  const setVolume = (val: number) => {
    try {
      localStorage.setItem('volume', String(val))
    } catch (error) {
      console.error('Failed to store volume', error)
    }
    state.current.value = val
    onChangeRef.current(val)
  }

  const clickVolumeIcon = () => {
    const s = state.current
    s.isMute = !s.isMute
    if (s.isMute) {
      s.lastValue = s.value
      setVolume(0)
    } else {
      setVolume(s.lastValue || 0.5)
    }
  }

  useImperativeHandle(ref, () => ({ toggleMute: clickVolumeIcon }))

  useEffect(() => {
    const storageVolume = localStorage.getItem('volume')
    if (storageVolume && !isNaN(Number(storageVolume))) setVolume(parseFloat(storageVolume))
    // Mount only, like legacy `mounted`.
  }, [])

  // Legacy listened to the non-standard `mousewheel` (`wheelDeltaY > 0` is up); `wheel` with `deltaY < 0` is the same gesture.
  const scroll = (e: WheelEvent) => {
    if (!e.deltaY) return
    if (e.deltaY < 0) setVolume(Math.min(1, state.current.value + 0.1))
    else setVolume(Math.max(0, state.current.value - 0.1))
  }
  const scrollRef = useRef(scroll)
  scrollRef.current = scroll
  const wheelListener = useRef((e: WheelEvent) => scrollRef.current(e)).current

  const setOpen = () => {
    setIsOpen(true)
    clearTimeout(state.current.openTimeout)
    state.current.openTimeout = setTimeout(() => {
      if (!state.current.isHovering && !state.current.isDragging) setIsOpen(false)
      else setOpen()
    }, 600)
  }

  const mouseover = () => {
    if (!state.current.isHovering) window.addEventListener('wheel', wheelListener)
    state.current.isHovering = true
    setOpen()
  }
  const mouseleave = () => {
    if (state.current.isHovering) window.removeEventListener('wheel', wheelListener)
    state.current.isHovering = false
  }

  const mousemove = useRef((e: MouseEvent) => {
    const diff = state.current.posY - e.y
    state.current.posY = e.y
    setVolume(clamp(state.current.value + diff / trackHeight))
    e.preventDefault()
  }).current
  const mouseup = useRef(() => {
    if (!state.current.isDragging) return
    state.current.isDragging = false
    setIsDragging(false)
    document.body.removeEventListener('mousemove', mousemove)
    document.body.removeEventListener('mouseup', mouseup)
  }).current

  const mousedownTrack = (e: ReactMouseEvent) => {
    state.current.isDragging = true
    setIsDragging(true)
    state.current.posY = e.nativeEvent.y
    setVolume(clamp(1 - e.nativeEvent.offsetY / trackHeight))
    document.body.addEventListener('mousemove', mousemove)
    document.body.addEventListener('mouseup', mouseup)
    e.preventDefault()
  }

  const clickVolumeTrack = (e: ReactMouseEvent) => setVolume(clamp(1 - e.nativeEvent.offsetY / trackHeight))

  useClickOutside(wrapperRef, () => setIsOpen(false))

  useEffect(
    () => () => {
      clearTimeout(state.current.openTimeout)
      window.removeEventListener('wheel', wheelListener)
      document.body.removeEventListener('mousemove', mousemove)
      document.body.removeEventListener('mouseup', mouseup)
    },
    [wheelListener, mousemove, mouseup]
  )

  const volumeIcon = value <= 0 ? 'volume_mute' : value <= 0.5 ? 'volume_down' : 'volume_up'
  const cursorBottom = trackHeight * value - 3

  return (
    <div ref={wrapperRef} className={cn('relative', className)} onMouseOver={mouseover} onMouseLeave={mouseleave}>
      <button aria-label={strings.LabelVolume} className="text-gray-300 hover:text-white" onMouseDown={(e) => e.preventDefault()} onMouseUp={(e) => e.preventDefault()} onClick={clickVolumeIcon}>
        <span className="material-symbols text-2xl sm:text-3xl">{volumeIcon}</span>
      </button>
      <div data-state={isOpen ? 'open' : 'closed'} className="transition-menux volumeMenu h-28 absolute bottom-2 w-6 py-2 bg-bg shadow-xs rounded-lg" style={{ top: '-116px', display: isOpen ? undefined : 'none' }}>
        <div data-testid="volume-track" className="w-1 h-full bg-gray-500 mx-2.5 relative cursor-pointer rounded-full" onMouseDown={mousedownTrack} onClick={clickVolumeTrack}>
          <div className="bg-gray-100 w-full absolute left-0 bottom-0 pointer-events-none rounded-full" style={{ height: value * trackHeight + 'px' }} />
          <div className={cn('w-2.5 h-2.5 bg-white shadow-xs rounded-full absolute pointer-events-none', isDragging && 'transform scale-125 origin-center')} style={{ bottom: cursorBottom + 'px', left: '-3px' }} />
        </div>
      </div>
    </div>
  )
})
