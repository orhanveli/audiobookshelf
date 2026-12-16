import { createElement, type ReactNode } from 'react'
import { toast as sonner } from 'sonner'
import { ToastView, type ToastType } from '@/components/ui/shadcn/sonner'

// Legacy `$toast` (vue-toastification) call shape on Sonner. The app mounts `Toaster` from `components/ui/shadcn/sonner`.

export interface ToastOptions {
  id?: string
  /** Milliseconds; `false` keeps it until closed (legacy `timeout: null`/`false`). Default 5000. */
  timeout?: number | false
  position?: 'top-right' | 'top-center' | 'bottom-center'
  /** Legacy vue-toastification defaults: both `true`. */
  closeButton?: boolean
  closeOnClick?: boolean
  /** Legacy `hideProgressBar: false` (the app default hides it). */
  progressBar?: boolean
  /** Legacy `toastClassName` / `bodyClassName`. */
  toastClassName?: string
  bodyClassName?: string
  onClick?(): void
  onClose?(): void
}

export interface ToastUpdateOptions extends ToastOptions {
  content?: ReactNode
  type?: Exclude<ToastType, 'default'>
}

interface Entry extends ToastOptions {
  type: ToastType
  content: ReactNode
}

const showing = new Map<string, Entry>()
let counter = 0

function show(id: string, entry: Entry): string {
  showing.set(id, entry)
  const close = () => sonner.dismiss(id)
  const closed = () => {
    if (showing.get(id) === entry) showing.delete(id)
    entry.onClose?.()
  }
  const onClick = () => {
    entry.onClick?.()
    if (entry.closeOnClick !== false) close()
  }
  const duration = entry.timeout === false ? Infinity : (entry.timeout ?? 5000)
  const progressMs = entry.progressBar && duration !== Infinity ? duration : undefined
  sonner.custom(() => createElement(ToastView, { type: entry.type, content: entry.content, closeButton: entry.closeButton !== false, progressMs, toastClassName: entry.toastClassName, bodyClassName: entry.bodyClassName, onClick, onClose: close }), {
    id,
    duration,
    position: entry.position ?? 'top-right',
    unstyled: true,
    onDismiss: closed,
    onAutoClose: closed
  })
  return id
}

function typed(type: Exclude<ToastType, 'default'>) {
  return (message: ReactNode, opts: ToastOptions = {}): string => show(opts.id ?? `toast-${++counter}`, { ...opts, type, content: message })
}

export const toast = {
  success: typed('success'),
  error: typed('error'),
  info: typed('info'),
  warning: typed('warning'),
  /** Updates the toast `id`, or shows it when it is not showing (legacy `$toast.update(id, …, true)`). */
  update(id: string, opts: ToastUpdateOptions): string {
    const prev = showing.get(id)
    return show(id, { ...prev, ...opts, id, type: opts.type ?? prev?.type ?? 'default', content: opts.content ?? prev?.content ?? '' })
  },
  /** Closes one toast, or every toast without an id. */
  dismiss(id?: string): void {
    sonner.dismiss(id)
  }
}
