import { cn } from '@/lib/cn'
import { Checkbox as CheckboxRoot } from './shadcn/checkbox'

export interface CheckboxProps {
  value: boolean
  onChange: (value: boolean) => void
  label?: string
  small?: boolean
  medium?: boolean
  /** Tailwind colour names, as legacy: `bg-${checkboxBg}`, `border-${borderColor}`, `text-${checkColor}`. */
  checkboxBg?: string
  borderColor?: string
  checkColor?: string
  labelClass?: string
  disabled?: boolean
  partial?: boolean
  ariaLabel?: string
  className?: string
}

/** Legacy `ui/Checkbox.vue` on the Radix checkbox. */
export function Checkbox({ value, onChange, label, small, medium, checkboxBg = 'white', borderColor = 'gray-400', checkColor = 'green-500', labelClass = '', disabled, partial, ariaLabel, className }: CheckboxProps) {
  const size = small ? 'w-4 h-4' : medium ? 'w-5 h-5' : 'w-6 h-6'
  const svgSize = small ? 'w-3 h-3' : medium ? 'w-3.5 h-3.5' : 'w-4 h-4'
  const labelClassname = labelClass || (small ? 'text-xs md:text-sm pl-1' : medium ? 'text-base md:text-lg pl-2' : 'pl-2')
  return (
    <label className={cn('flex justify-start items-center', !disabled && 'cursor-pointer', className)}>
      <CheckboxRoot
        checked={partial ? 'indeterminate' : value}
        // Legacy toggleCheckbox: always the opposite of `value` (from partial too).
        onCheckedChange={() => onChange(!value)}
        // Legacy toggled on Enter as well (enterKeydown); Radix toggles only on Space.
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !disabled) onChange(!value)
        }}
        disabled={disabled}
        aria-label={ariaLabel || undefined}
        partial={partial}
        className={`bg-${checkboxBg} border-${borderColor} ${size} ${!disabled ? 'cursor-pointer' : ''}`}
        checkClassName={`text-${checkColor} ${svgSize}`}
      />
      {label && <div className={cn('select-none', labelClassname, disabled ? 'text-gray-400' : 'text-gray-100')}>{label}</div>}
    </label>
  )
}
