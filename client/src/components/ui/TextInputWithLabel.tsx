import { useId, type ReactNode, type Ref } from 'react'
import { cn } from '@/lib/cn'
import { TextInput } from './TextInput'

export interface TextInputWithLabelProps {
  value: string | number | null | undefined
  onChange?: (value: string) => void
  onBlur?: () => void
  label?: string
  placeholder?: string
  note?: string
  type?: string
  min?: string | number
  readonly?: boolean
  disabled?: boolean
  inputClass?: string
  showCopy?: boolean
  trimWhitespace?: boolean
  autocomplete?: string
  className?: string
  /** Replaces the label (legacy default slot). */
  children?: ReactNode
  ref?: Ref<HTMLInputElement>
}

/** Legacy `ui/TextInputWithLabel.vue`. */
export function TextInputWithLabel({ value, onChange, onBlur, label, placeholder, note, type = 'text', min, readonly, disabled, inputClass, showCopy, trimWhitespace, autocomplete, className, children, ref }: TextInputWithLabelProps) {
  const identifier = useId()
  return (
    <div className={cn('w-full', className)}>
      {children ?? (
        <label htmlFor={identifier} className={cn('px-1 text-sm font-semibold', disabled && 'text-gray-400')}>
          {label}
          {note && <em className="font-normal text-xs pl-2">{note}</em>}
        </label>
      )}
      <TextInput ref={ref} placeholder={placeholder || label} inputId={identifier} value={value} onChange={onChange} disabled={disabled} readonly={readonly} type={type} min={min} showCopy={showCopy} autocomplete={autocomplete} className={cn('w-full', inputClass)} trimWhitespace={trimWhitespace} onBlur={onBlur} />
    </div>
  )
}
