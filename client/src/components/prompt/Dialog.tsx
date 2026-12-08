import type { ReactNode } from 'react'
import { Dialog as DialogRoot, DialogContent, DialogTitle } from '../ui/shadcn/dialog'

export interface PromptDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Default `true`. Legacy never closed this dialog itself; `false` lets a backdrop click close it. */
  persistent?: boolean
  width?: number | string
  height?: number | string
  children?: ReactNode
}

const px = (v: number | string) => (typeof v === 'string' ? v : v + 'px')

/** Legacy `prompt/Dialog.vue`: a centred container on a dimmed backdrop; the caller renders the box and its buttons. */
export function Dialog({ open, onOpenChange, persistent = true, width = 500, height = 'unset', children }: PromptDialogProps) {
  return (
    <DialogRoot open={open} onOpenChange={onOpenChange} modal={false}>
      <DialogContent
        aria-modal="true"
        className="modal modal-bg w-full h-full fixed top-0 left-0 bg-primary/75 flex items-center justify-center z-40"
        onEscapeKeyDown={(e) => e.preventDefault()}
        onInteractOutside={(e) => e.preventDefault()}
        onClick={(e) => {
          if (!persistent && e.target === e.currentTarget) onOpenChange(false)
        }}
      >
        <DialogTitle className="sr-only">dialog</DialogTitle>
        <div className="absolute top-0 left-0 right-0 w-full h-36 bg-linear-to-t from-transparent via-black-500 to-black-700 opacity-90 pointer-events-none" />
        <div className="modal-content-zoom relative text-white" style={{ minWidth: '400px', minHeight: '200px', height: px(height), width: px(width) }}>
          {children}
        </div>
      </DialogContent>
    </DialogRoot>
  )
}
