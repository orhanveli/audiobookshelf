import { useState } from 'react'
import { cn } from '@/lib/cn'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from './shadcn/dropdown-menu'

export interface DropdownItem<T extends string | number = string | number> {
  text: string | number
  value: T
  subtext?: string
}

export type DropdownItems<T extends string | number> = (DropdownItem<T> | T)[]

/** Legacy `itemsToShow`: plain strings and numbers become `{ text, value }`. */
export function toDropdownItems<T extends string | number>(items: DropdownItems<T>): DropdownItem<T>[] {
  return items.map((i): DropdownItem<T> => (typeof i === 'object' ? i : { text: i, value: i }))
}

export function longLabel(label: string | undefined, selected: DropdownItem | undefined): string {
  let result = ''
  if (label) result += label + ': '
  if (selected?.text) result += selected.text
  if (selected?.subtext) result += ' ' + selected.subtext
  return result
}

export function dropdownButtonClass(small: boolean | undefined, disabled: boolean | undefined): string {
  // Legacy also had `border-opacity-70`, a no-op in Tailwind 4; tailwind-merge reads it as a border colour and dropped `border-gray-600`.
  return cn(small ? 'h-9' : 'h-10', disabled ? 'cursor-not-allowed border-gray-600 bg-primary/70 text-gray-400' : 'cursor-pointer border-gray-600 bg-primary text-gray-100')
}

export interface DropdownProps<T extends string | number> {
  value: T | null | undefined
  onChange: (value: T) => void
  label?: string
  items: DropdownItems<T>
  disabled?: boolean
  small?: boolean
  menuMaxHeight?: string
  className?: string
}

/** Legacy `ui/Dropdown.vue` on the Radix dropdown menu (arrow keys, Enter, Escape and outside click). */
export function Dropdown<T extends string | number>({ value, onChange, label = '', items, disabled, small, menuMaxHeight = '224px', className }: DropdownProps<T>) {
  const [showMenu, setShowMenu] = useState(false)
  const itemsToShow = toDropdownItems(items)
  const selectedItem = itemsToShow.find((i) => i.value === value)

  return (
    <div className={cn('relative w-full', className)}>
      {label && <p className={cn('text-sm font-semibold px-1', disabled && 'text-gray-300')}>{label}</p>}
      <DropdownMenu open={showMenu} onOpenChange={setShowMenu}>
        <DropdownMenuTrigger asChild disabled={disabled}>
          <button type="button" aria-label={longLabel(label, selectedItem)} className={cn('relative w-full border rounded-sm shadow-xs pl-3 pr-8 py-2 text-left sm:text-sm', dropdownButtonClass(small, disabled))}>
            <span className="flex items-center">
              <span className={cn('block truncate font-sans', selectedItem?.subtext && 'font-semibold', small && 'text-sm')}>{selectedItem?.text ?? ''}</span>
              {selectedItem?.subtext && <span>:&nbsp;</span>}
              {selectedItem?.subtext && <span className="font-normal block truncate font-sans text-sm text-gray-400">{selectedItem.subtext}</span>}
            </span>
            <span className="ml-3 absolute inset-y-0 right-0 flex items-center pr-2 pointer-events-none">
              <span className="material-symbols text-2xl">expand_more</span>
            </span>
          </button>
        </DropdownMenuTrigger>
        {/* Portaled (legacy rendered it in place at z-10), so it sits at z-60 to show above modals. */}
        <DropdownMenuContent sideOffset={-1} className="transition-menu z-60 w-(--radix-dropdown-menu-trigger-width) bg-primary border border-black-200 shadow-lg rounded-md py-1 ring-1 ring-black/5 overflow-auto sm:text-sm" style={{ maxHeight: menuMaxHeight }}>
          {itemsToShow.map((item) => (
            <DropdownMenuItem key={item.value} className="text-gray-100 relative py-2 cursor-pointer hover:bg-black-400 data-highlighted:bg-black-400" onSelect={() => onChange(item.value)}>
              <div className="flex items-center">
                <span className={cn('ml-3 block truncate font-sans text-sm', item.subtext && 'font-semibold')}>{item.text}</span>
                {item.subtext && <span>:&nbsp;</span>}
                {item.subtext && <span className="font-normal block truncate font-sans text-sm text-gray-400">{item.subtext}</span>}
              </div>
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}
