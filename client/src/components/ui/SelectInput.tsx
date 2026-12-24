import { useState } from 'react'
import { cn } from '@/lib/cn'
import { dropdownButtonClass, longLabel, toDropdownItems, type DropdownItems } from './Dropdown'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from './shadcn/dropdown-menu'

export interface SelectInputProps<T extends string | number> {
  value: T | null | undefined
  onChange: (value: T) => void
  label?: string
  labelHidden?: boolean
  items: DropdownItems<T>
  placeholder?: string
  disabled?: boolean
  small?: boolean
  menuMaxHeight?: string
  className?: string
}

/** Legacy `ui/SelectInput.vue`: like `Dropdown` with a placeholder; its menu was appended to `body` at z-60. */
export function SelectInput<T extends string | number>({ value, onChange, label = '', labelHidden, items, placeholder = '', disabled, small, menuMaxHeight = '224px', className }: SelectInputProps<T>) {
  const [showMenu, setShowMenu] = useState(false)
  const itemsToShow = toDropdownItems(items)
  const selectedItem = itemsToShow.find((i) => i.value === value)
  const selectedText = selectedItem?.text ?? ''

  return (
    <div className={cn('relative w-full', className)}>
      {label && !labelHidden && <p className={cn('text-sm font-semibold px-1', disabled && 'text-gray-300')}>{label}</p>}
      <DropdownMenu open={showMenu} onOpenChange={setShowMenu}>
        <DropdownMenuTrigger asChild disabled={disabled}>
          <button type="button" aria-label={longLabel(label, selectedItem)} className={cn('relative w-full border rounded-sm shadow-xs pl-3 pr-8 py-2 text-left sm:text-sm', dropdownButtonClass(small, disabled))}>
            <span className="flex items-center">
              <span className={cn('block truncate font-sans', selectedItem?.subtext && 'font-semibold', small && 'text-sm', !selectedText && 'text-gray-400')}>{selectedText || placeholder}</span>
              {selectedItem?.subtext && <span>:&nbsp;</span>}
              {selectedItem?.subtext && <span className="font-normal block truncate font-sans text-sm text-gray-400">{selectedItem.subtext}</span>}
            </span>
            <span className="ml-3 absolute inset-y-0 right-0 flex items-center pr-2 pointer-events-none">
              <span className="material-symbols text-2xl">expand_more</span>
            </span>
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent sideOffset={-4} className="transition-menu z-60 w-(--radix-dropdown-menu-trigger-width) bg-primary border border-black-200 shadow-lg rounded-md py-1 ring-1 ring-black/5 overflow-auto sm:text-sm" style={{ maxHeight: menuMaxHeight }}>
          {itemsToShow.map((item) => (
            <DropdownMenuItem key={item.value} id={'listbox-option-' + item.value} className="text-gray-100 relative py-2 cursor-pointer hover:bg-black-400 data-highlighted:bg-black-400" onSelect={() => onChange(item.value)}>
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
