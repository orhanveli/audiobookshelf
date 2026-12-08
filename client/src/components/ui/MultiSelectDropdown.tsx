import { useRef, useState, type MouseEvent } from 'react'
import { cn } from '@/lib/cn'
import { useStrings } from '@/lib/i18n'
import { Popover, PopoverAnchor, PopoverContent } from './shadcn/popover'

export interface MultiSelectDropdownProps<T extends string | number> {
  value: T[]
  onChange: (value: T[]) => void
  items: { text: string; value: T }[]
  label?: string
  className?: string
}

const preventDefault = (e: MouseEvent) => {
  e.stopPropagation()
  e.preventDefault()
}

/** Legacy `ui/MultiSelectDropdown.vue`: chips of the selected values; a click toggles a checklist menu. */
export function MultiSelectDropdown<T extends string | number>({ value, onChange, items, label, className }: MultiSelectDropdownProps<T>) {
  const strings = useStrings()
  const [showMenu, setShowMenu] = useState(false)
  const wrapperRef = useRef<HTMLDivElement>(null)
  const selected = value || []
  const selectedItems = selected.map((v) => items.find((i) => i.value === v) || { text: String(v), value: v })

  const clickedOption = (e: MouseEvent, item: { value: T }) => {
    preventDefault(e)
    onChange(selected.includes(item.value) ? selected.filter((s) => s !== item.value) : selected.concat([item.value]))
  }

  return (
    <div className={cn('w-full', className)}>
      <p className="px-1 text-sm font-semibold">{label}</p>
      <div className="relative">
        <Popover open={showMenu} onOpenChange={setShowMenu}>
          <PopoverAnchor asChild>
            <div
              ref={wrapperRef}
              style={{ minHeight: '40px' }}
              className="flex-wrap relative w-full shadow-xs flex items-center bg-primary border border-gray-600 rounded-md px-2 py-1 cursor-pointer"
              onClick={(e) => {
                preventDefault(e)
                setShowMenu(!showMenu)
              }}
              onMouseUp={preventDefault}
              onMouseDown={(e) => e.preventDefault()}
            >
              {selectedItems.map((item) => (
                <div key={item.value} className="rounded-full px-2 py-1 ma-0.5 text-xs bg-bg flex flex-nowrap whitespace-nowrap items-center relative">
                  <div className="w-full h-full rounded-full absolute top-0 left-0 opacity-0 hover:opacity-100 px-1 bg-bg/75 flex items-center justify-end cursor-pointer">
                    <span
                      className="material-symbols text-white hover:text-error"
                      style={{ fontSize: '1.1rem' }}
                      onClick={(e) => {
                        e.stopPropagation()
                        onChange(selected.filter((i) => i !== item.value))
                      }}
                    >
                      close
                    </span>
                  </div>
                  {item.text}
                </div>
              ))}
            </div>
          </PopoverAnchor>
          <PopoverContent
            asChild
            sideOffset={-4}
            onOpenAutoFocus={(e) => e.preventDefault()}
            onCloseAutoFocus={(e) => e.preventDefault()}
            // The wrapper toggles the menu itself; Radix would close it first and the click would reopen it.
            onInteractOutside={(e) => wrapperRef.current?.contains(e.target as Node) && e.preventDefault()}
          >
            <ul className="transition-menu z-60 w-(--radix-popover-trigger-width) bg-primary border border-black-200 shadow-lg max-h-56 rounded-md py-1 text-base ring-1 ring-black/5 overflow-auto focus:outline-hidden sm:text-sm" role="listbox" aria-labelledby="listbox-label">
              {items.map((item) => (
                <li key={item.value} className="text-gray-50 select-none relative py-2 pr-9 cursor-pointer hover:bg-black-400" role="option" aria-selected={selected.includes(item.value)} onClick={(e) => clickedOption(e, item)} onMouseUp={preventDefault} onMouseDown={(e) => e.preventDefault()}>
                  <p className="font-normal ml-3 block truncate">{item.text}</p>
                  {selected.includes(item.value) && (
                    <div className="text-yellow-400 absolute inset-y-0 right-0 my-auto w-5 h-5 mr-3 overflow-hidden">
                      <span className="material-symbols text-xl">check</span>
                    </div>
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
      </div>
    </div>
  )
}
