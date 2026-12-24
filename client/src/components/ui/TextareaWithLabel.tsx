import type { Ref } from 'react'
import { cn } from '@/lib/cn'
import { TextareaInput } from './TextareaInput'

export interface TextareaWithLabelProps {
  value: string | number | null | undefined
  onChange?: (value: string) => void
  label?: string
  disabled?: boolean
  readonly?: boolean
  rows?: number
  className?: string
  ref?: Ref<HTMLTextAreaElement>
}

/** Legacy `ui/TextareaWithLabel.vue`. */
export function TextareaWithLabel({ value, onChange, label, disabled, readonly, rows = 2, className, ref }: TextareaWithLabelProps) {
  return (
    <div className={cn('w-full', className)}>
      <p className={cn('px-1 text-sm font-semibold', disabled ? 'text-gray-400' : '')}>{label}</p>
      <TextareaInput ref={ref} value={value} onChange={onChange} disabled={disabled} readonly={readonly} rows={rows} className="w-full" />
    </div>
  )
}
