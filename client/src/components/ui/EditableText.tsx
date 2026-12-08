import { useImperativeHandle, useRef, type KeyboardEvent, type Ref } from 'react'
import { cn } from '@/lib/cn'
import { useNativeChange } from './TextInput'
import './inputs.css'

export interface EditableTextProps {
  value: string | number | null | undefined
  onChange?: (value: string) => void
  onCommit?: (value: string) => void
  onKeyUp?: (e: KeyboardEvent<HTMLInputElement>) => void
  onFocus?: () => void
  onBlur?: () => void
  placeholder?: string
  readonly?: boolean
  type?: string
  disabled?: boolean
  className?: string
  ref?: Ref<HTMLInputElement>
}

/** Legacy `ui/EditableText.vue`. */
export function EditableText({ value, onChange, onCommit, onKeyUp, onFocus, onBlur, placeholder, readonly, type = 'text', disabled, className, ref }: EditableTextProps) {
  const inputRef = useRef<HTMLInputElement>(null)
  useImperativeHandle(ref, () => inputRef.current!, [])
  useNativeChange(inputRef, onCommit)
  return <input ref={inputRef} value={value ?? ''} type={type} readOnly={readonly} disabled={disabled} placeholder={placeholder} className={cn('abs-editable-text py-2 px-1 bg-transparent border-b/0 border-gray-400 focus:border-opacity-100 focus:outline-hidden', className)} onChange={(e) => onChange?.(e.target.value)} onKeyUp={onKeyUp} onFocus={onFocus} onBlur={onBlur} />
}
