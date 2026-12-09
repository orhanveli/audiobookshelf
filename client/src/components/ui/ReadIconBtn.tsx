import type { MouseEvent } from 'react'
import { useStrings } from '@/lib/i18n'
import './IconBtn.css'

/** Legacy `ui/ReadIconBtn.vue`: mark finished / not finished. */
export function ReadIconBtn({ isRead, disabled, borderless, className, onClick }: { isRead?: boolean; disabled?: boolean; borderless?: boolean; className?: string; onClick?: () => void }) {
  const strings = useStrings()
  const click = (e: MouseEvent) => {
    e.stopPropagation()
    if (disabled) {
      e.preventDefault()
      return
    }
    onClick?.()
  }
  return (
    <button aria-label={isRead ? strings.MessageMarkAsNotFinished : strings.MessageMarkAsFinished} className={`icon-btn rounded-md flex items-center justify-center h-9 w-9 relative ${borderless ? '' : 'bg-primary border border-gray-600'} ${className ?? ''}`} onClick={click}>
      <div className="w-5 h-5 relative">{isRead ? <span className="material-symbols fill text-xl text-success">beenhere</span> : <span className="material-symbols text-xl text-white">beenhere</span>}</div>
    </button>
  )
}
