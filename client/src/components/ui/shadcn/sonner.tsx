import type { MouseEvent, ReactNode } from 'react'
import { Toaster as Sonner, type ToasterProps } from 'sonner'
import './sonner.css'
import { toastIconPaths } from './toast-icons'

// shadcn sonner wrapper restyled to legacy vue-toastification (`hideProgressBar`, not draggable): fixed dark theme,
// top-right, 5 s default, every toast stacked and expanded. Toasts render `ToastView` (lib/toast.ts) unstyled.

export type ToastType = 'success' | 'error' | 'info' | 'warning' | 'default'

/**
 * Default offsets, as vue-toastification placed its container: from 600px up 1em from the edge plus 4px padding (20px
 * at 16px fonts); below 600px at the top edge with no padding. Sonner switches from `offset` to `mobileOffset` below 600px.
 * The app bar / toolbar body classes move the top edge in `sonner.css`.
 */
const Toaster = (props: ToasterProps) => <Sonner theme="dark" position="top-right" expand visibleToasts={20} gap={16} duration={5000} offset={{ top: 'calc(1em + 4px)', right: 20, bottom: 20, left: 20 }} mobileOffset={0} swipeDirections={[]} className="abs-toaster" {...props} />

interface ToastViewProps {
  type: ToastType
  content: ReactNode
  closeButton: boolean
  /** Shows the legacy progress bar running for this many milliseconds. */
  progressMs?: number
  toastClassName?: string
  bodyClassName?: string
  onClick: () => void
  onClose: () => void
}

/** Markup and classes of a vue-toastification toast (icon, body, close button); the CSS is in `sonner.css`. */
function ToastView({ type, content, closeButton, progressMs, toastClassName, bodyClassName, onClick, onClose }: ToastViewProps) {
  const icon = type === 'default' ? toastIconPaths.info : toastIconPaths[type]
  const close = (e: MouseEvent) => {
    e.stopPropagation()
    onClose()
  }
  return (
    <div role="alert" className={`Vue-Toastification__toast Vue-Toastification__toast--${type} ${toastClassName ?? ''}`} onClick={onClick}>
      <svg aria-hidden="true" className="Vue-Toastification__icon" role="img" xmlns="http://www.w3.org/2000/svg" viewBox={icon.viewBox}>
        <path fill="currentColor" d={icon.d} />
      </svg>
      <div className={`Vue-Toastification__toast-body ${bodyClassName ?? ''}`}>{content}</div>
      {closeButton && (
        <button type="button" aria-label="close" className="Vue-Toastification__close-button" onClick={close}>
          ×
        </button>
      )}
      {progressMs !== undefined && <div className="Vue-Toastification__progress-bar" style={{ animationDuration: `${progressMs}ms` }} />}
    </div>
  )
}

export { Toaster, ToastView }
