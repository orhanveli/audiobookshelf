import { useRef, useState, type CSSProperties } from 'react'
import { cn } from '@/lib/cn'
import { useStrings } from '@/lib/i18n'
import { useClickOutside } from '@/lib/use-click-outside'

export interface SortSelectItem {
  text: string
  value: string
}

export interface SortSelectProps {
  value: string
  /** Legacy `v-model` input. */
  onChange: (value: string) => void
  descending: boolean
  /** Legacy `descending.sync`. */
  onDescendingChange: (descending: boolean) => void
  items: SortSelectItem[]
  /** Legacy `@change`. */
  onCommit?: (value: string) => void
  /** Legacy `class` at the call site; applied to the component's own root element. */
  className?: string
}

interface SortMenuProps extends SortSelectProps {
  /** Shown for `value` (LibrarySortSelect maps `book.` sorts). */
  selectedText: string
  /** What a pick of a new value also does (LibrarySortSelect resets the direction). */
  onPick?: (value: string) => void
  buttonClassName?: string
  menuClassName?: string
  menuStyle?: CSSProperties
}

/** The sort dropdown shared by legacy `SortSelect.vue` and `LibrarySortSelect.vue`. */
export function SortMenu({ value, onChange, descending, onDescendingChange, items, onCommit, className, selectedText, onPick, buttonClassName, menuClassName, menuStyle }: SortMenuProps) {
  const strings = useStrings()
  const [showMenu, setShowMenu] = useState(false)
  const wrapperRef = useRef<HTMLDivElement>(null)
  useClickOutside(wrapperRef, () => setShowMenu(false))
  const sortLabel = descending ? strings.LabelSortDescending : strings.LabelSortAscending
  const icon = descending ? 'expand_more' : 'expand_less'

  const clickedOption = (val: string) => {
    if (value === val) {
      onDescendingChange(!descending)
    } else {
      onChange(val)
      onPick?.(val)
    }
    setShowMenu(false)
    onCommit?.(val)
  }

  return (
    <div ref={wrapperRef} className={cn('relative', className)}>
      <button type="button" className={cn('relative w-full h-full border border-gray-500 hover:border-gray-400 rounded-sm shadow-xs pl-3 pr-3 py-0 text-left focus:outline-hidden cursor-pointer', buttonClassName)} aria-haspopup="menu" aria-expanded={showMenu} onClick={(e) => (e.preventDefault(), setShowMenu(!showMenu))}>
        <span className="flex items-center justify-between">
          <span className={cn('block truncate text-xs', !selectedText && 'text-gray-300')}>{selectedText}</span>
          <span className="material-symbols text-lg text-yellow-400" aria-label={sortLabel}>
            {icon}
          </span>
        </span>
      </button>

      <ul style={{ ...menuStyle, ...(showMenu ? undefined : { display: 'none' }) }} className={cn('absolute z-10 mt-1 w-full bg-bg border border-black-200 shadow-lg max-h-80 rounded-md py-1 ring-1 ring-black/5 overflow-auto focus:outline-hidden text-sm', menuClassName)} role="menu">
        {items.map((item) => (
          <li key={item.value} className={cn('select-none relative py-2 pr-9 cursor-pointer hover:bg-white/5', item.value === value ? 'bg-white/5 text-yellow-400' : 'text-gray-200 hover:text-white')} role="menuitem" onClick={() => clickedOption(item.value)}>
            <div className="flex items-center">
              <span className="font-normal ml-3 block truncate">{item.text}</span>
            </div>
            {item.value === value && (
              <span className="text-yellow-400 absolute inset-y-0 right-0 flex items-center pr-4">
                <span className="material-symbols text-xl" aria-label={sortLabel}>
                  {icon}
                </span>
              </span>
            )}
          </li>
        ))}
      </ul>
    </div>
  )
}

/** Legacy `components/controls/SortSelect.vue`. */
export function SortSelect(props: SortSelectProps) {
  return <SortMenu {...props} selectedText={props.items.find((i) => i.value === props.value)?.text ?? ''} />
}
