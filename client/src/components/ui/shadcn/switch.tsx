import { Switch as SwitchPrimitive } from 'radix-ui'
import type { ComponentProps, CSSProperties } from 'react'
import { cn } from '@/lib/cn'

// shadcn switch restyled to legacy `ui/ToggleSwitch.vue`: colours and sizes come from the caller.

function Switch({ className, thumbClassName, thumbStyle, ...props }: ComponentProps<typeof SwitchPrimitive.Root> & { thumbClassName?: string; thumbStyle?: CSSProperties }) {
  return (
    <SwitchPrimitive.Root data-slot="switch" className={cn('border rounded-full border-black-100 flex items-center cursor-pointer justify-start', className)} {...props}>
      <SwitchPrimitive.Thumb data-slot="switch-thumb" className={cn('rounded-full border border-black-50 shadow-sm transform transition-transform duration-100', thumbClassName)} style={thumbStyle} />
    </SwitchPrimitive.Root>
  )
}

export { Switch }
