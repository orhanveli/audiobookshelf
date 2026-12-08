import { useEffect, useImperativeHandle, useRef, useState, type FocusEvent, type KeyboardEvent, type Ref, type RefObject } from 'react'
import { copyToClipboard } from '@/lib/clipboard'
import { cn } from '@/lib/cn'
import './inputs.css'

export interface TextInputProps {
  value: string | number | null | undefined
  /** Every keystroke (legacy `v-model`). */
  onChange?: (value: string) => void
  /** The native `change` event (legacy `@change`). */
  onCommit?: (value: string) => void
  onKeyUp?: (e: KeyboardEvent<HTMLInputElement>) => void
  onFocus?: () => void
  onBlur?: () => void
  onClear?: () => void
  placeholder?: string
  readonly?: boolean
  type?: string
  disabled?: boolean
  paddingY?: number
  paddingX?: number
  noSpinner?: boolean
  textCenter?: boolean
  clearable?: boolean
  inputId?: string
  inputName?: string
  showCopy?: boolean
  step?: string | number
  min?: string | number
  customInputClass?: string
  trimWhitespace?: boolean
  autocomplete?: string
  className?: string
  /** The `<input>` (legacy `setFocus()` / `blur()` / `isFocused` through `$refs`). */
  ref?: Ref<HTMLInputElement>
}

/** Calls `handler` on the element's native `change` event (React's `onChange` is the `input` event). */
export function useNativeChange(ref: RefObject<HTMLInputElement | HTMLTextAreaElement | null>, handler: ((value: string) => void) | undefined): void {
  const handlerRef = useRef(handler)
  handlerRef.current = handler
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const listener = () => handlerRef.current?.(el.value)
    el.addEventListener('change', listener)
    return () => el.removeEventListener('change', listener)
  }, [ref])
}

/** Legacy `ui/TextInput.vue`. */
export function TextInput({ value, onChange, onCommit, onKeyUp, onFocus, onBlur, onClear, placeholder, readonly, type = 'text', disabled, paddingY = 2, paddingX = 3, noSpinner, textCenter, clearable, inputId, inputName, showCopy, step, min, customInputClass, trimWhitespace, autocomplete, className, ref }: TextInputProps) {
  const [showPassword, setShowPassword] = useState(false)
  const [isHovering, setIsHovering] = useState(false)
  const [hasCopied, setHasCopied] = useState(false)
  const [isInvalidDate, setIsInvalidDate] = useState(false)
  const copyTimeout = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(copyTimeout.current), [])
  const inputRef = useRef<HTMLInputElement>(null)
  useImperativeHandle(ref, () => inputRef.current!, [])
  useNativeChange(inputRef, onCommit)

  const classList = [showCopy ? 'pl-3 pr-8' : `px-${paddingX}`, `py-${paddingY}`, noSpinner && 'no-spinner', textCenter && 'text-center', customInputClass, isInvalidDate ? 'border-error' : 'focus:border-gray-300 border-gray-600']
  const actualType = type === 'password' && showPassword ? 'text' : type

  const copy = () => {
    clearTimeout(copyTimeout.current)
    void copyToClipboard(String(value ?? '')).then(() => {
      setHasCopied(true)
      copyTimeout.current = setTimeout(() => setHasCopied(false), 2000)
    })
  }
  const blurred = (e: FocusEvent<HTMLInputElement>) => {
    if (trimWhitespace && e.target.value !== e.target.value.trim()) onChange?.(e.target.value.trim())
    onBlur?.()
  }
  const keyup = (e: KeyboardEvent<HTMLInputElement>) => {
    onKeyUp?.(e)
    if (type === 'datetime-local') setIsInvalidDate(!!e.currentTarget.validity?.badInput)
  }
  const hover = type === 'password' ? { onMouseOver: () => setIsHovering(true), onMouseLeave: () => setIsHovering(false) } : {}

  return (
    <div className={cn('relative', className)} {...hover}>
      <input
        ref={inputRef}
        id={inputId}
        name={inputName}
        value={value ?? ''}
        type={actualType}
        step={step}
        min={min}
        readOnly={readonly}
        disabled={disabled}
        placeholder={placeholder}
        autoComplete={autocomplete}
        dir="auto"
        className={cn('abs-text-input rounded-sm bg-primary text-gray-200 focus:bg-bg focus:outline-hidden border h-full w-full', classList)}
        onChange={(e) => onChange?.(e.target.value)}
        onBlur={blurred}
        onFocus={() => onFocus?.()}
        onKeyUp={keyup}
      />
      {clearable && !!value && (
        <div className="absolute top-0 right-0 h-full px-2 flex items-center justify-center">
          <span
            className="material-symbols text-gray-300 cursor-pointer"
            style={{ fontSize: '1.1rem' }}
            onClick={(e) => {
              e.stopPropagation()
              e.preventDefault()
              onChange?.('')
              onClear?.()
            }}
          >
            close
          </span>
        </div>
      )}
      {type === 'password' && isHovering ? (
        <div className="absolute top-0 right-0 h-full px-4 flex items-center justify-center">
          <span
            className="material-symbols text-gray-400 cursor-pointer text-lg"
            onClick={(e) => {
              e.stopPropagation()
              e.preventDefault()
              setShowPassword(!showPassword)
            }}
          >
            {!showPassword ? 'visibility' : 'visibility_off'}
          </span>
        </div>
      ) : showCopy ? (
        <div className="absolute top-0 right-0 h-full px-2 flex items-center justify-center">
          <span
            className={cn('material-symbols cursor-pointer text-lg', hasCopied ? 'text-success' : 'text-gray-400 hover:text-white')}
            onClick={(e) => {
              e.stopPropagation()
              e.preventDefault()
              copy()
            }}
          >
            {!hasCopied ? 'content_copy' : 'done'}
          </span>
        </div>
      ) : null}
    </div>
  )
}
