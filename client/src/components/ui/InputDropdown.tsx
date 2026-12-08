import { useEffect, useRef, useState, type MouseEvent } from 'react'
import { cn } from '@/lib/cn'
import { useMenuKeyboardNavigation } from '@/lib/use-menu-keyboard-navigation'

export interface InputDropdownProps {
  value: string | number | null | undefined
  onChange: (value: string | null) => void
  /** A typed value that is not one of `items`. */
  onNewItem?: (value: string) => void
  disabled?: boolean
  label?: string
  items: string[]
  editable?: boolean
  showAllWhenEmpty?: boolean
  className?: string
}

/** Legacy `ui/InputDropdown.vue`: a text input with matching suggestions below it. */
export function InputDropdown({ value, onChange, onNewItem, disabled, label, items, editable = true, showAllWhenEmpty, className }: InputDropdownProps) {
  const [isFocused, setIsFocused] = useState(false)
  const [textInput, setTextInput] = useState<string | null>(value == null ? null : String(value))
  const inputRef = useRef<HTMLInputElement>(null)
  const menuRef = useRef<HTMLUListElement>(null)
  const latest = useRef({ value, textInput, isFocused, items })
  latest.current = { value, textInput, isFocused, items }

  useEffect(() => setTextInput(value == null ? null : String(value)), [value])

  const input = value == null ? null : String(value)
  let itemsToShow: string[]
  if (!editable) itemsToShow = items
  else if (!textInput || textInput === input) itemsToShow = showAllWhenEmpty ? items : []
  else itemsToShow = items.filter((i) => String(i).toLowerCase().includes(textInput.toLowerCase()))

  const commit = () => {
    const text = latest.current.textInput
    const val = text ? text.trim() : null
    onChange(val)
    if (val && !latest.current.items.includes(val)) onNewItem?.(val)
  }
  const clickedOption = (_e: unknown, item: string) => {
    setTextInput(null)
    onChange(item)
    inputRef.current?.blur()
  }
  const nav = useMenuKeyboardNavigation({ items: itemsToShow, onSelect: clickedOption, onSubmit: commit, menuRef })

  const inputBlur = () => {
    if (!latest.current.isFocused) return
    setTimeout(() => {
      if (document.activeElement === inputRef.current) return
      setIsFocused(false)
      const { value: current, textInput: text } = latest.current
      if ((current == null ? null : String(current)) !== text) commit()
    }, 50)
  }

  const preventDefault = (e: MouseEvent) => {
    e.stopPropagation()
    e.preventDefault()
  }

  return (
    <div className={cn('w-full', className)}>
      {label && <label className={cn('px-1 text-sm font-semibold', disabled && 'text-gray-400')}>{label}</label>}
      <div className="relative">
        <form
          onSubmit={(e) => {
            e.preventDefault()
            commit()
          }}
        >
          <div className={cn('input-wrapper flex-wrap relative w-full shadow-xs flex items-center border border-gray-600 rounded-sm px-2 py-2', disabled ? 'pointer-events-none bg-black-300 text-gray-400' : 'bg-primary')}>
            <input ref={inputRef} value={textInput ?? ''} disabled={disabled} readOnly={!editable} aria-label={label} className="h-full w-full bg-transparent focus:outline-hidden px-1" onChange={(e) => setTextInput(e.target.value)} onFocus={() => setIsFocused(true)} onBlur={inputBlur} onKeyDown={nav.handleKeyDown} />
          </div>
        </form>

        {isFocused && itemsToShow.length > 0 && (
          <ul ref={menuRef} className="absolute z-50 mt-0 w-full bg-bg border border-black-200 shadow-lg max-h-56 rounded-sm py-1 text-base ring-1 ring-black/5 overflow-auto focus:outline-hidden sm:text-sm" role="listbox" aria-labelledby="listbox-label">
            {itemsToShow.map((item) => (
              <li key={item} className={cn('text-gray-50 select-none relative py-2 pr-3 cursor-pointer hover:bg-black-400', nav.isItemSelected(item) && 'text-yellow-300')} role="option" aria-selected={input === item} onClick={(e) => clickedOption(e, item)} onMouseUp={preventDefault} onMouseDown={(e) => e.preventDefault()}>
                <div className="flex items-center">
                  <span className="font-normal ml-3 block truncate">{item}</span>
                </div>
                {input === item && (
                  <span className="text-yellow-400 absolute inset-y-0 right-0 flex items-center pr-4">
                    <span className="material-symbols text-xl">check</span>
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}
