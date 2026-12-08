import { useState, type ReactNode } from 'react'
import { Tooltip as TooltipRoot, TooltipContent, TooltipProvider, TooltipTrigger } from './shadcn/tooltip'

export interface TooltipProps {
  /** Shown as text; pass a node for markup built in React. */
  text: ReactNode
  /**
   * Render a string `text` as HTML (legacy `innerHTML`). Only for markup from i18n strings or the code itself, never for
   * user or server data.
   */
  html?: boolean
  direction?: 'right' | 'left' | 'top' | 'bottom'
  /** Milliseconds of hovering before it shows. */
  delayOnShow?: number
  disabled?: boolean
  className?: string
  children?: ReactNode
}

/** Legacy `ui/Tooltip.vue` on Radix: a hover tooltip on the wrapping div, hidden below `sm`. */
export function Tooltip({ text, html, direction = 'right', delayOnShow = 0, disabled, className, children }: TooltipProps) {
  // Always controlled: `disabled` flips at runtime (legacy LazyBookCard), and Radix warns when `open` toggles between controlled and uncontrolled.
  const [open, setOpen] = useState(false)
  const content = html && typeof text === 'string' ? <span dangerouslySetInnerHTML={{ __html: text }} /> : text
  return (
    <TooltipProvider delayDuration={delayOnShow}>
      <TooltipRoot open={!disabled && open} onOpenChange={setOpen}>
        <TooltipTrigger asChild>
          <div className={className}>{children}</div>
        </TooltipTrigger>
        <TooltipContent side={direction}>{content}</TooltipContent>
      </TooltipRoot>
    </TooltipProvider>
  )
}
