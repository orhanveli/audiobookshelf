import { Checkbox as CheckboxPrimitive } from 'radix-ui'
import type { ComponentProps } from 'react'
import { cn } from '@/lib/cn'

// shadcn checkbox restyled to legacy `ui/Checkbox.vue`: the box and check classes come from the caller.

function Checkbox({ className, checkClassName, partial, ...props }: ComponentProps<typeof CheckboxPrimitive.Root> & { checkClassName?: string; partial?: boolean }) {
  return (
    <CheckboxPrimitive.Root data-slot="checkbox" className={cn('border-2 rounded-sm flex shrink-0 justify-center items-center outline-hidden', className)} {...props}>
      {partial ? (
        <span className="material-symbols text-base leading-none text-gray-400">remove</span>
      ) : (
        <CheckboxPrimitive.Indicator data-slot="checkbox-indicator" asChild>
          <svg className={cn('fill-current pointer-events-none', checkClassName)} viewBox="0 0 20 20">
            <path d="M0 11l2-2 5 5L18 3l2 2L7 18z" />
          </svg>
        </CheckboxPrimitive.Indicator>
      )}
    </CheckboxPrimitive.Root>
  )
}

export { Checkbox }
