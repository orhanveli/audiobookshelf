import { useEffect, useRef, type MouseEvent, type ReactNode } from 'react'
import { px } from '@/lib/dom'
import { useUiStore } from '@/stores/ui'
import { LoadingIndicator } from '../ui/LoadingIndicator'
import { Dialog, DialogContent, DialogTitle } from '../ui/shadcn/dialog'

/**
 * Every dialog needs an accessible name (screen readers only; the internal `name` is not one): a `title`, or an
 * `ariaLabel` when there is no title to use. Leaving both out fails the typecheck.
 */
export type DialogName = { title: string; ariaLabel?: string } | { title?: string; ariaLabel: string }

export type ModalProps = ModalBaseProps & DialogName

interface ModalBaseProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Pushed on `modalStack` while open (legacy `setOpenModal`). */
  name: string
  width?: number | string
  height?: number | string
  contentMarginTop?: number
  zIndex?: number
  /** Legacy `bg-primary/${bgOpacity}`; default `bg-primary/75`. */
  bgOpacityClass?: string
  /** A backdrop click does not close it (Escape still does, like legacy). */
  persistent?: boolean
  /** Shows the loading overlay and ignores backdrop clicks. */
  processing?: boolean
  /** Legacy `outer` slot: rendered on the backdrop, outside the content box. */
  outerContent?: ReactNode
  children?: ReactNode
}

/** Legacy `checkActiveElementIsInput` (layouts/default.vue) without `button`: Escape while typing does not close the modal. */
const typingTags = ['input', 'select', 'textarea', 'trix-editor']
const isTyping = () => typingTags.includes(document.activeElement?.tagName.toLowerCase() ?? '')

/** Legacy `modals/Modal.vue` on a non-modal Radix dialog (legacy did not trap focus or lock the page). */
export function Modal({ open, onOpenChange, name, title, ariaLabel, width = 500, height = 'unset', contentMarginTop = 50, zIndex = 60, bgOpacityClass = 'bg-primary/75', persistent, processing, outerContent, children }: ModalProps) {
  const contentRef = useRef<HTMLDivElement>(null)
  const preventClickOutside = useRef(false)

  useEffect(() => {
    if (!open) return
    const { pushModal, popModal } = useUiStore.getState()
    pushModal(name)
    document.documentElement.classList.add('modal-open')
    return () => {
      popModal(name)
      document.documentElement.classList.remove('modal-open')
    }
  }, [open, name])

  const clickBg = (e: MouseEvent) => {
    if (contentRef.current?.contains(e.target as Node)) return
    if (useUiStore.getState().confirm) return // legacy `showing-prompt`
    if (preventClickOutside.current) {
      preventClickOutside.current = false
      return
    }
    if (processing || persistent) return
    if ((e.target as Element).classList?.contains('modal-bg')) onOpenChange(false)
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange} modal={false}>
      <DialogContent
        aria-modal="true"
        className={`modal modal-bg w-full h-full fixed top-0 left-0 bg-primary flex items-center justify-center z-${zIndex} ${bgOpacityClass}`}
        // Radix calls this only when the modal is the innermost open layer: an open menu, popover or inner modal takes
        // the Escape first. Legacy closed through the `modal-hotkey` bus instead; this replaces that for Escape.
        onEscapeKeyDown={(e) => {
          e.preventDefault()
          // Another modal on top (legacy `innerModalOpen`) handles its own Escape.
          if (useUiStore.getState().modalStack.at(-1) !== name || isTyping()) return
          onOpenChange(false)
        }}
        onInteractOutside={(e) => e.preventDefault()}
        onOpenAutoFocus={(e) => {
          e.preventDefault()
          contentRef.current?.focus()
        }}
        onClick={clickBg}
      >
        <DialogTitle className="sr-only">{title ?? ariaLabel}</DialogTitle>
        <div className="absolute top-0 left-0 right-0 w-full h-36 bg-linear-to-t from-transparent via-black-500 to-black-700 opacity-90 pointer-events-none" />

        <button className="absolute top-4 right-4 landscape:top-4 landscape:right-4 md:portrait:top-5 md:portrait:right-5 lg:top-5 lg:right-5 inline-flex text-gray-200 hover:text-white" aria-label="Close modal" onClick={() => onOpenChange(false)}>
          <span className="material-symbols text-2xl landscape:text-2xl md:portrait:text-4xl lg:text-4xl">close</span>
        </button>
        {outerContent}
        <div ref={contentRef} tabIndex={0} className="modal-content-zoom relative text-white outline-hidden" style={{ minWidth: '380px', minHeight: '200px', maxWidth: '100vw', height: px(height), width: px(width), marginTop: contentMarginTop + 'px' }} onMouseDown={() => (preventClickOutside.current = true)} onMouseUp={() => (preventClickOutside.current = false)}>
          {children}
          {processing && (
            <div className="absolute top-0 left-0 right-0 bottom-0 w-full h-full bg-black/60 rounded-lg flex items-center justify-center">
              <LoadingIndicator />
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
