import { Link } from '@tanstack/react-router'
import type { MouseEvent, ReactNode } from 'react'
import { cn } from '@/lib/cn'

/** The legacy inline spinner SVG of `ui/Btn.vue` and `ui/IconBtn.vue`. */
export function SpinnerSvg() {
  return (
    <svg className="animate-spin" style={{ width: '24px', height: '24px' }} viewBox="0 0 24 24">
      <path fill="currentColor" d="M12,4V2A10,10 0 0,0 2,12H4A8,8 0 0,1 12,4Z" />
    </svg>
  )
}

export interface BtnProps {
  color?: string
  /** Omitted like legacy's `type=""`, so a button inside a form submits it. */
  type?: 'button' | 'submit'
  small?: boolean
  loading?: boolean
  disabled?: boolean
  to?: string
  paddingX?: number
  paddingY?: number
  /** Shown instead of the spinner while loading. */
  progress?: string
  className?: string
  ariaLabel?: string
  onClick?: (e: MouseEvent<HTMLElement>) => void
  children?: ReactNode
}

/** Legacy `ui/Btn.vue`: `.abs-btn` (hover/disabled overlay in app.css), a router link when `to` is set. */
export function Btn({ color = 'bg-primary', type, small, loading, disabled, to, paddingX, paddingY, progress, className, ariaLabel, onClick, children }: BtnProps) {
  const classList = [loading ? 'text-white/0' : 'text-white', color]
  if (small) {
    classList.push('text-sm')
    if (paddingX === undefined) classList.push('px-4')
    if (paddingY === undefined) classList.push('py-1')
  } else {
    if (paddingX === undefined) classList.push('px-8')
    if (paddingY === undefined) classList.push('py-2')
  }
  if (paddingX !== undefined) classList.push(`px-${paddingX}`)
  if (paddingY !== undefined) classList.push(`py-${paddingY}`)
  if (disabled) classList.push('cursor-not-allowed')

  if (to) {
    // Legacy `to` strings carry their query (`/audiobook/:id/manage?tool=m4b`); the router takes it as `search`.
    // `to` is a free-form path, not a typed route, so `search`/`params` are cast past the route types.
    const [path, query] = to.split('?')
    const search = Object.fromEntries(new URLSearchParams(query ?? ''))
    return (
      <Link to={path} search={search as never} params={{} as never} aria-label={ariaLabel} className={cn('abs-btn rounded-md shadow-md relative border border-gray-600 text-center', classList, className)} onClick={onClick}>
        {children}
        {loading && (
          <div className="text-white/100 absolute top-0 left-0 w-full h-full flex items-center justify-center">
            <SpinnerSvg />
          </div>
        )}
      </Link>
    )
  }
  return (
    <button aria-label={ariaLabel} className={cn('abs-btn rounded-md shadow-md relative border border-gray-600', classList, className)} disabled={disabled || loading} type={type} onMouseDown={(e) => e.preventDefault()} onClick={onClick}>
      {children}
      {loading && <div className="text-white/100 absolute top-0 left-0 w-full h-full flex items-center justify-center">{progress ? <span>{progress}</span> : <SpinnerSvg />}</div>}
    </button>
  )
}
