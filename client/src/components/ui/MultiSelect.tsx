import { useEffect, useId, useImperativeHandle, useRef, useState, type ClipboardEvent, type KeyboardEvent, type MouseEvent, type Ref, type RefObject } from 'react'
import { cn } from '@/lib/cn'
import { stopAndPrevent } from '@/lib/dom'
import { useStrings } from '@/lib/i18n'
import { useMenuKeyboardNavigation } from '@/lib/use-menu-keyboard-navigation'
import { Popover, PopoverAnchor, PopoverContent } from './shadcn/popover'
import './inputs.css'

export interface MultiSelectProps {
  value: string[]
  onChange: (value: string[]) => void
  items?: string[]
  label?: string
  disabled?: boolean
  readonly?: boolean
  showEdit?: boolean
  menuDisabled?: boolean
  onEdit?: (item: string) => void
  onNewItem?: (item: string) => void
  onRemovedItem?: (item: string) => void
  className?: string
  ref?: Ref<ChipInputHandle>
}

/** Legacy `$refs.<select>.isFocused` / `forceBlur()` of the chip inputs (batch edit's `blurBatchForm`). */
export interface ChipInputHandle {
  readonly isFocused: boolean
  /** Synchronous: commits pending text as the blur commit does (calling `onChange` now), then blurs the input. */
  forceBlur(): void
}

/** Paste handling of legacy `ui/MultiSelect.vue` and `ui/MultiSelectQueryInput.vue`: split on `;`, trim, drop empties and repeats. */
export function splitPasted(text: string): string[] {
  return [
    ...new Set(
      text
        .split(';')
        .map((i) => i.trim())
        .filter((i) => i)
    )
  ]
}

/** Legacy `setInputWidth` of the chip inputs: a fixed width, or, after typing settles, one that fits the text. */
export function setChipInputWidth(input: RefObject<HTMLInputElement | null>, width?: string): void {
  if (width) {
    if (input.current) input.current.style.width = width
    return
  }
  setTimeout(() => {
    if (input.current) input.current.style.width = input.current.value.length * 7 + 24 + 'px'
  }, 50)
}

/** Legacy `clickWrapper` of the chip inputs: a click on the chip box toggles the input's focus (and so the menu). */
export function clickChipWrapper(e: MouseEvent, input: RefObject<HTMLInputElement | null>, disabled: boolean | undefined, showMenu: boolean): void {
  stopAndPrevent(e)
  if (disabled) return
  if (showMenu) input.current?.blur()
  else input.current?.focus()
}

/** Legacy `ui/MultiSelect.vue`: chips plus a free-text input with a filtered suggestion menu (Radix popover, legacy appended it to `body`). */
export function MultiSelect({ value, onChange, items = [], label, disabled, readonly, showEdit, menuDisabled = false, onEdit, onNewItem, onRemovedItem, className, ref }: MultiSelectProps) {
  const strings = useStrings()
  const identifier = useId()
  const [textInput, setTextInput] = useState<string | null>(null)
  const [currentSearch, setCurrentSearch] = useState<string | null>(null)
  const [filteredItems, setFilteredItems] = useState<string[] | null>(null)
  const [isFocused, setIsFocused] = useState(false)
  const [inputFocused, setInputFocused] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const menuRef = useRef<HTMLUListElement>(null)
  const typingTimeout = useRef<ReturnType<typeof setTimeout>>(undefined)
  // Timers read the latest values, as the legacy component read `this`.
  const latest = useRef({ value, items, textInput, isFocused })
  latest.current = { value, items, textInput, isFocused }
  useEffect(() => () => clearTimeout(typingTimeout.current), [])

  const selected = value || []
  const showMenu = isFocused && !menuDisabled
  const itemsToShow = !currentSearch || !textInput || !filteredItems ? items : filteredItems

  const resetText = () => {
    setTextInput(null)
    setCurrentSearch(null)
    nav.setSelectedIndex(null)
  }
  const setInputWidth = (width?: string) => setChipInputWidth(inputRef, width)

  const clickedOption = (e: { stopPropagation(): void; preventDefault(): void } | null, itemValue: string) => {
    e?.stopPropagation()
    e?.preventDefault()
    setInputWidth('24px')
    inputRef.current?.focus()
    const current = latest.current.value || []
    let newSelected: string[]
    if (current.includes(itemValue)) {
      newSelected = current.filter((s) => s !== itemValue)
      onRemovedItem?.(itemValue)
    } else {
      newSelected = current.concat([itemValue])
    }
    resetText()
    onChange(newSelected)
  }

  /** Legacy `insertNewItem` for each item, emitting the final list once. */
  const insertNewItems = (newItems: string[]) => {
    const next = [...(latest.current.value || [])]
    for (const item of newItems) if (!next.includes(item)) next.push(item)
    onChange(next)
    newItems.forEach((item) => onNewItem?.(item))
    resetText()
  }

  const submitForm = () => {
    const text = latest.current.textInput
    if (!text) return
    const cleaned = text.trim()
    if (!cleaned) {
      resetText()
      setTimeout(() => inputRef.current?.blur())
    } else if (latest.current.items.includes(cleaned)) {
      clickedOption(null, cleaned)
    } else {
      insertNewItems([cleaned])
    }
    setInputWidth('24px')
  }

  const nav = useMenuKeyboardNavigation({ items: itemsToShow, onSelect: clickedOption, onSubmit: submitForm, menuRef })

  const search = () => {
    const text = latest.current.textInput
    if (!text) {
      setFilteredItems(null)
      return
    }
    setCurrentSearch(text)
    setFilteredItems(latest.current.items.filter((i) => String(i).toLowerCase().includes(text.toLowerCase())))
  }

  const keydownInput = (e: KeyboardEvent<HTMLInputElement>) => {
    nav.handleKeyDown(e)
    clearTimeout(typingTimeout.current)
    typingTimeout.current = setTimeout(search, 100)
    setInputWidth()
  }

  const inputPaste = (e: ClipboardEvent<HTMLInputElement>) => {
    const input = e.currentTarget
    setTimeout(() => {
      const pastedItems = splitPasted(input.value || '')
      // Filter out items already selected
      const itemsToAdd = pastedItems.filter((i) => !(latest.current.value || []).some((s) => s.toLowerCase() === i.toLowerCase()))
      if (pastedItems.length && !itemsToAdd.length) {
        setTextInput(null)
        setCurrentSearch(null)
      } else if (itemsToAdd.length) {
        insertNewItems(itemsToAdd)
      }
    }, 10)
  }

  const inputBlur = () => {
    if (!latest.current.isFocused) return
    setTimeout(() => {
      if (document.activeElement === inputRef.current) return
      setIsFocused(false)
      if (latest.current.textInput) submitForm()
    }, 50)
  }

  // Legacy `forceBlur`: the blur commit, now; the input's own blur then sees `isFocused` false and does nothing.
  useImperativeHandle(ref, () => ({
    get isFocused() {
      return latest.current.isFocused
    },
    forceBlur() {
      latest.current.isFocused = false
      setIsFocused(false)
      if (latest.current.textInput) submitForm()
      inputRef.current?.blur()
    }
  }))

  const clickWrapper = (e: MouseEvent) => clickChipWrapper(e, inputRef, disabled, showMenu)

  const removeItem = (item: string, idx: number) => {
    const remaining = selected.slice()
    remaining.splice(idx, 1)
    onChange(remaining)
    onRemovedItem?.(item)
  }

  return (
    <div className={cn('w-full', className)}>
      <label htmlFor={identifier} className={cn('px-1 text-sm font-semibold', disabled && 'text-gray-400')}>
        {label}
      </label>
      <div className="relative">
        <form
          onSubmit={(e) => {
            e.preventDefault()
            submitForm()
          }}
        >
          <Popover open={showMenu}>
            <PopoverAnchor asChild>
              <div style={{ minHeight: '36px' }} className={cn('flex-wrap relative w-full shadow-xs flex items-center border border-gray-600 rounded-sm px-2 py-1', disabled ? 'bg-black-300' : 'bg-primary', !readonly && 'cursor-text')} onClick={clickWrapper} onMouseUp={stopAndPrevent} onMouseDown={(e) => e.preventDefault()}>
                {/* Use index in the key in case the same value exists multiple times */}
                {selected.map((item, idx) => (
                  <div key={item + '-' + idx} data-chip="" className="rounded-full px-2 py-1 mx-0.5 my-0.5 text-xs bg-bg flex flex-nowrap break-all items-center relative">
                    {!disabled && (
                      <div className={cn('w-full h-full rounded-full absolute top-0 left-0 px-1 bg-bg/75 flex items-center justify-end opacity-0 hover:opacity-100', inputFocused && 'opacity-100')}>
                        {showEdit && (
                          <button
                            type="button"
                            aria-label={strings.ButtonEdit}
                            className="material-symbols text-white hover:text-warning cursor-pointer"
                            style={{ fontSize: '1.1rem' }}
                            onClick={(e) => {
                              e.stopPropagation()
                              onEdit?.(item)
                            }}
                          >
                            edit
                          </button>
                        )}
                        <button
                          type="button"
                          aria-label={strings.ButtonRemove}
                          className="material-symbols text-white hover:text-error focus:text-error cursor-pointer"
                          style={{ fontSize: '1.1rem' }}
                          tabIndex={0}
                          onClick={(e) => {
                            e.stopPropagation()
                            removeItem(item, idx)
                          }}
                          onKeyDown={(e) => {
                            if (e.key !== 'Enter') return
                            e.stopPropagation()
                            e.preventDefault()
                            removeItem(item, idx)
                          }}
                          onFocus={() => setInputFocused(true)}
                          onBlur={() => setInputFocused(false)}
                        >
                          close
                        </button>
                      </div>
                    )}
                    {item}
                  </div>
                ))}
                <input ref={inputRef} id={identifier} value={textInput ?? ''} disabled={disabled} className={cn('abs-multi-select-input h-full bg-primary focus:outline-hidden px-1 w-6', readonly && 'hidden')} onChange={(e) => setTextInput(e.target.value)} onKeyDown={keydownInput} onFocus={() => setIsFocused(true)} onBlur={inputBlur} onPaste={inputPaste} />
              </div>
            </PopoverAnchor>
            <PopoverContent asChild onOpenAutoFocus={(e) => e.preventDefault()} onCloseAutoFocus={(e) => e.preventDefault()}>
              <ul ref={menuRef} className="z-60 w-(--radix-popover-trigger-width) bg-bg border border-black-200 shadow-lg max-h-56 rounded-md py-1 text-base ring-1 ring-black/5 overflow-auto focus:outline-hidden sm:text-sm" role="listbox" aria-labelledby="listbox-label">
                {itemsToShow.map((item) => (
                  <li key={item} className={cn('text-gray-50 select-none relative py-2 pr-9 cursor-pointer hover:bg-black-400', nav.isItemSelected(item) && 'text-yellow-300')} role="option" aria-selected={selected.includes(item)} onClick={(e) => clickedOption(e, item)} onMouseUp={stopAndPrevent} onMouseDown={(e) => e.preventDefault()}>
                    <div className="flex items-center">
                      <span className="font-normal ml-3 block truncate">{item}</span>
                    </div>
                    {selected.includes(item) && (
                      <span className="text-yellow-400 absolute inset-y-0 right-0 flex items-center pr-4">
                        <span className="material-symbols text-xl">check</span>
                      </span>
                    )}
                  </li>
                ))}
                {!itemsToShow.length && (
                  <li className="text-gray-50 select-none relative py-2 pr-9" role="option" aria-selected={false}>
                    <div className="flex items-center justify-center">
                      <span className="font-normal">{strings.MessageNoItems}</span>
                    </div>
                  </li>
                )}
              </ul>
            </PopoverContent>
          </Popover>
        </form>
      </div>
    </div>
  )
}
