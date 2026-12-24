import { useEffect, useId, useImperativeHandle, useRef, useState, type ClipboardEvent, type KeyboardEvent, type MouseEvent, type Ref } from 'react'
import { useLibrary } from '@/api/libraries'
import type { FilterDataEntity } from '@/api/types/library'
import { cn } from '@/lib/cn'
import { stopAndPrevent } from '@/lib/dom'
import { useStrings } from '@/lib/i18n'
import { useMenuKeyboardNavigation } from '@/lib/use-menu-keyboard-navigation'
import { useLibraryStore } from '@/stores/library'
import { clickChipWrapper, setChipInputWidth, splitPasted, type ChipInputHandle } from './MultiSelect'
import { Popover, PopoverAnchor, PopoverContent } from './shadcn/popover'
import './inputs.css'

/** A chip: an existing entity, or a new one with id `new-<timestamp>[-<index>]`. */
export interface QueryItem {
  id: string
  name: string
  [key: string]: unknown
}

export interface MultiSelectQueryInputProps {
  value: QueryItem[]
  onChange: (value: QueryItem[]) => void
  /** The current library's filter data list to search. */
  filterKey: 'authors' | 'series'
  label?: string
  disabled?: boolean
  readonly?: boolean
  showEdit?: boolean
  textKey?: string
  onAdd?: () => void
  onEdit?: (item: QueryItem) => void
  onNewItem?: (item: QueryItem) => void
  onRemovedItem?: (id: string) => void
  className?: string
  ref?: Ref<ChipInputHandle>
}

/** Legacy `ui/MultiSelectQueryInput.vue`: chips of `{ id, name }` searched in the current library's filter data. */
export function MultiSelectQueryInput({ value, onChange, filterKey, label, disabled, readonly, showEdit, textKey = 'name', onAdd, onEdit, onNewItem, onRemovedItem, className, ref }: MultiSelectQueryInputProps) {
  const strings = useStrings()
  const identifier = useId()
  const currentLibraryId = useLibraryStore((s) => s.currentLibraryId)
  const filterData = useLibrary(currentLibraryId).data?.filterdata
  const [textInput, setTextInput] = useState<string | null>(null)
  const [currentSearch, setCurrentSearch] = useState<string | null>(null)
  const [isFocused, setIsFocused] = useState(false)
  const [inputFocused, setInputFocused] = useState(false)
  const [items, setItems] = useState<FilterDataEntity[]>([])
  const inputRef = useRef<HTMLInputElement>(null)
  const menuRef = useRef<HTMLUListElement>(null)
  const typingTimeout = useRef<ReturnType<typeof setTimeout>>(undefined)
  const latest = useRef({ value, items, textInput, isFocused, filterData })
  latest.current = { value, items, textInput, isFocused, filterData }
  useEffect(() => () => clearTimeout(typingTimeout.current), [])

  const selected = value || []
  const showMenu = isFocused && !!currentSearch
  const getIsSelected = (id: string) => selected.some((i) => i.id === id)

  const resetText = () => {
    setTextInput(null)
    setCurrentSearch(null)
    nav.setSelectedIndex(null)
  }
  const setInputWidth = (width?: string) => setChipInputWidth(inputRef, width)

  const clickedOption = (e: { stopPropagation(): void; preventDefault(): void } | null, item: FilterDataEntity) => {
    e?.stopPropagation()
    e?.preventDefault()
    setInputWidth('24px')
    inputRef.current?.focus()
    const current = latest.current.value || []
    let newSelected: QueryItem[]
    if (current.some((i) => i.id === item.id)) {
      newSelected = current.filter((s) => s.id !== item.id)
      onRemovedItem?.(item.id)
    } else {
      newSelected = current.concat([{ id: item.id, name: item.name }])
    }
    resetText()
    onChange(newSelected)
  }

  const insertNewItems = (newItems: QueryItem[]) => {
    const next = [...(latest.current.value || [])]
    for (const item of newItems) if (!next.some((i) => i.name === item.name)) next.push(item)
    onChange(next)
    newItems.forEach((item) => onNewItem?.(item))
    resetText()
  }

  const submitForm = () => {
    const text = latest.current.textInput?.trim()
    if (!text) return
    setTextInput(text)
    const matchesItem = latest.current.items.find((i) => i.name === text)
    if (matchesItem) clickedOption(null, matchesItem)
    else insertNewItems([{ id: `new-${Date.now()}`, name: text }])
    setInputWidth('24px')
  }

  const nav = useMenuKeyboardNavigation({ items, onSelect: clickedOption, onSubmit: submitForm, menuRef })

  const search = () => {
    const text = latest.current.textInput
    if (!text) return
    setCurrentSearch(text)
    const dataToSearch = latest.current.filterData?.[filterKey] || []
    setItems(dataToSearch.filter((au) => au.name.toLowerCase().includes(text.toLowerCase().trim())))
  }

  const keydownInput = (e: KeyboardEvent<HTMLInputElement>) => {
    nav.handleKeyDown(e)
    clearTimeout(typingTimeout.current)
    typingTimeout.current = setTimeout(search, 250)
    setInputWidth()
  }

  const inputPaste = (e: ClipboardEvent<HTMLInputElement>) => {
    const input = e.currentTarget
    setTimeout(() => {
      const pastedItems = splitPasted(input.value || '')
      const itemsToAdd = pastedItems.filter((i) => !(latest.current.value || []).some((s) => String(s[textKey]).toLowerCase() === i.toLowerCase()))
      if (pastedItems.length && !itemsToAdd.length) {
        setTextInput(null)
        setCurrentSearch(null)
      } else if (itemsToAdd.length) {
        const now = Date.now()
        insertNewItems(itemsToAdd.map((name, index) => ({ id: `new-${now}-${index}`, name })))
      }
    }, 10)
  }

  const inputBlur = () => {
    if (!latest.current.isFocused) return
    if (typeof latest.current.textInput === 'string') setTextInput(latest.current.textInput.trim())
    setTimeout(() => {
      if (document.activeElement === inputRef.current) return
      setIsFocused(false)
      if (latest.current.textInput) submitForm()
    }, 50)
  }

  // Legacy `forceBlur`: the blur commit, now (`submitForm` trims as legacy did); the input's own blur then does nothing.
  useImperativeHandle(ref, () => ({
    get isFocused() {
      return latest.current.isFocused
    },
    forceBlur() {
      latest.current.isFocused = false
      setIsFocused(false)
      if (typeof latest.current.textInput === 'string') {
        latest.current.textInput = latest.current.textInput.trim()
        setTextInput(latest.current.textInput)
      }
      if (latest.current.textInput) submitForm()
      inputRef.current?.blur()
    }
  }))

  const clickWrapper = (e: MouseEvent) => clickChipWrapper(e, inputRef, disabled, showMenu)

  const removeItem = (id: string) => {
    onChange(selected.filter((i) => i.id !== id))
    onRemovedItem?.(id)
  }

  const focusHandlers = { onFocus: () => setInputFocused(true), onBlur: () => setInputFocused(false) }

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
              <div style={{ minHeight: '36px' }} className={cn('flex-wrap relative w-full shadow-xs flex items-center border border-gray-600 rounded-sm px-2 py-0.5', disabled ? 'bg-black-300' : 'bg-primary', !readonly && 'cursor-text')} onClick={clickWrapper} onMouseUp={stopAndPrevent} onMouseDown={(e) => e.preventDefault()}>
                {selected.map((item) => (
                  <div key={item.id} data-chip="" className="rounded-full px-2 py-0.5 m-0.5 text-xs bg-bg flex flex-nowrap whitespace-nowrap items-center justify-center relative min-w-12">
                    {!disabled && (
                      <div className={cn('w-full h-full rounded-full absolute top-0 left-0 opacity-0 hover:opacity-100 px-1 bg-bg/75 flex items-center justify-end cursor-pointer', inputFocused && 'opacity-100')}>
                        {showEdit && (
                          <button
                            type="button"
                            aria-label={strings.ButtonEdit}
                            className="material-symbols text-base text-white hover:text-warning focus:text-warning mr-1"
                            tabIndex={0}
                            onClick={(e) => {
                              e.stopPropagation()
                              onEdit?.(item)
                            }}
                            onKeyDown={(e) => {
                              if (e.key !== 'Enter') return
                              e.stopPropagation()
                              e.preventDefault()
                              onEdit?.(item)
                            }}
                            {...focusHandlers}
                          >
                            edit
                          </button>
                        )}
                        <button
                          type="button"
                          aria-label={strings.ButtonRemove}
                          className="material-symbols text-white hover:text-error focus:text-error"
                          style={{ fontSize: '1.1rem' }}
                          tabIndex={0}
                          onClick={(e) => {
                            e.stopPropagation()
                            removeItem(item.id)
                          }}
                          onKeyDown={(e) => {
                            if (e.key !== 'Enter') return
                            e.stopPropagation()
                            removeItem(item.id)
                          }}
                          {...focusHandlers}
                        >
                          close
                        </button>
                      </div>
                    )}
                    {String(item[textKey] ?? '')}
                  </div>
                ))}
                {showEdit && !disabled && (
                  <div className="rounded-full cursor-pointer w-6 h-6 mx-0.5 bg-bg flex items-center justify-center">
                    <button
                      type="button"
                      aria-label={strings.ButtonAdd}
                      className="material-symbols text-white hover:text-success focus:text-success pt-px pr-px"
                      style={{ fontSize: '1.1rem' }}
                      tabIndex={0}
                      onClick={(e) => {
                        e.stopPropagation()
                        onAdd?.()
                      }}
                      onKeyDown={(e) => {
                        if (e.key !== 'Enter') return
                        e.stopPropagation()
                        onAdd?.()
                      }}
                    >
                      add
                    </button>
                  </div>
                )}
                <input ref={inputRef} id={identifier} value={textInput ?? ''} disabled={disabled} className={cn('abs-multi-select-input h-full bg-primary focus:outline-hidden px-1 w-6', readonly && 'hidden')} onChange={(e) => setTextInput(e.target.value)} onKeyDown={keydownInput} onFocus={() => setIsFocused(true)} onBlur={inputBlur} onPaste={inputPaste} />
              </div>
            </PopoverAnchor>
            <PopoverContent asChild onOpenAutoFocus={(e) => e.preventDefault()} onCloseAutoFocus={(e) => e.preventDefault()}>
              <ul ref={menuRef} className="z-60 w-(--radix-popover-trigger-width) bg-bg border border-black-200 shadow-lg max-h-56 rounded-md py-1 text-base ring-1 ring-black/5 overflow-auto focus:outline-hidden sm:text-sm" role="listbox" aria-labelledby="listbox-label">
                {items.map((item) => (
                  <li key={item.id} className={cn('text-gray-50 select-none relative py-2 pr-9 cursor-pointer hover:bg-black-400', nav.isItemSelected(item) && 'text-yellow-300')} role="option" aria-selected={getIsSelected(item.id)} onClick={(e) => clickedOption(e, item)} onMouseUp={stopAndPrevent} onMouseDown={(e) => e.preventDefault()}>
                    <div className="flex items-center">
                      <span className="font-normal ml-3 block truncate">{item.name}</span>
                    </div>
                    {getIsSelected(item.id) && (
                      <span className="text-yellow-400 absolute inset-y-0 right-0 flex items-center pr-4">
                        <span className="material-symbols text-xl">check</span>
                      </span>
                    )}
                  </li>
                ))}
                {!items.length && (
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
