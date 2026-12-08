import type { ReactNode } from 'react'
import { Tooltip as TooltipRoot, TooltipContent, TooltipProvider, TooltipTrigger } from './shadcn/tooltip'

export interface TooltipProps {
  /** A string is HTML unless `plaintext` (legacy `innerHTML`); pass a node for markup built in React. */
  text: ReactNode
  direction?: 'right' | 'left' | 'top' | 'bottom'
  /** Milliseconds of hovering before it shows. */
  delayOnShow?: number
  disabled?: boolean
  plaintext?: boolean
  className?: string
  children?: ReactNode
}

/** Legacy `ui/Tooltip.vue` on Radix: a hover tooltip on the wrapping div, hidden below `sm`. */
export function Tooltip({ text, direction = 'right', delayOnShow = 0, disabled, plaintext, className, children }: TooltipProps) {
  const content = typeof text === 'string' && !plaintext ? <span dangerouslySetInnerHTML={{ __html: text }} /> : text
  return (
    <TooltipProvider delayDuration={delayOnShow}>
      <TooltipRoot open={disabled ? false : undefined}>
        <TooltipTrigger asChild>
          <div className={className}>{children}</div>
        </TooltipTrigger>
        <TooltipContent side={direction}>{content}</TooltipContent>
      </TooltipRoot>
    </TooltipProvider>
  )
}
