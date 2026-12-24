import type { MouseEvent } from 'react'
import { cn } from '@/lib/cn'
import { SpinnerSvg } from './Btn'
import './IconBtn.css'

export interface IconBtnProps {
  icon: string
  disabled?: boolean
  bgColor?: string
  outlined?: boolean
  borderless?: boolean
  loading?: boolean
  iconFontSize?: string
  size?: number
  ariaLabel?: string
  className?: string
  onClick?: (e: MouseEvent<HTMLButtonElement>) => void
}

/** Legacy `ui/IconBtn.vue`: a square Material Symbols button; the click does not bubble. */
export function IconBtn({ icon, disabled, bgColor = 'bg-primary', outlined, borderless, loading, iconFontSize = '', size = 9, ariaLabel, className, onClick }: IconBtnProps) {
  const fontSize = iconFontSize || (icon === 'edit' ? '1.25rem' : '1.4rem')
  const click = (e: MouseEvent<HTMLButtonElement>) => {
    e.preventDefault()
    if (disabled || loading) return
    onClick?.(e)
    e.stopPropagation()
  }
  return (
    <button aria-label={ariaLabel} className={cn('icon-btn rounded-md flex items-center justify-center relative', `h-${size} w-${size}`, !borderless && `${bgColor} border border-gray-600`, className)} disabled={disabled || loading} onMouseDown={(e) => e.preventDefault()} onClick={click}>
      {loading ? (
        <div className="text-white/100 absolute top-0 left-0 w-full h-full flex items-center justify-center">
          <SpinnerSvg />
        </div>
      ) : (
        <span className={outlined ? 'material-symbols' : 'material-symbols fill'} style={{ fontSize }}>
          {icon}
        </span>
      )}
    </button>
  )
}
