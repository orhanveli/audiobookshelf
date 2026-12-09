import { useImperativeHandle, useRef, type Ref } from 'react'
import { cn } from '@/lib/cn'
import { useNativeChange } from './TextInput'
import './inputs.css'

export interface TextareaInputProps {
  value: string | number | null | undefined
  onChange?: (value: string) => void
  /** The native `change` event (legacy `@change`). */
  onCommit?: (value: string) => void
  placeholder?: string
  readonly?: boolean
  rows?: number
  transparent?: boolean
  disabled?: boolean
  className?: string
  ref?: Ref<HTMLTextAreaElement>
}

/** Legacy `ui/TextareaInput.vue`. */
export function TextareaInput({ value, onChange, onCommit, placeholder, readonly, rows = 2, transparent, disabled, className, ref }: TextareaInputProps) {
  const inputRef = useRef<HTMLTextAreaElement>(null)
  useImperativeHandle(ref, () => inputRef.current!, [])
  useNativeChange(inputRef, onCommit)
  return <textarea ref={inputRef} value={value ?? ''} rows={rows} readOnly={readonly} disabled={disabled} placeholder={placeholder} dir="auto" className={cn('abs-textarea-input py-2 px-3 rounded-sm bg-primary text-gray-200 focus:border-gray-500 focus:outline-hidden', transparent ? '' : 'border border-gray-600', className)} onChange={(e) => onChange?.(e.target.value)} />
}
