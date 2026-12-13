import { useRef, useState } from 'react'
import { cn } from '@/lib/cn'
import { useStrings } from '@/lib/i18n'
import { useClickOutside } from '@/lib/use-click-outside'

export interface FilterSelectItem {
  text: string
  value: string
  sublist?: boolean
}

export interface FilterSelectProps {
  value: string
  /** Legacy `v-model` input. */
  onChange: (value: string) => void
  items: FilterSelectItem[]
  /** Legacy `@change` (fired after the value changes, also when it resets to `all`). */
  onCommit?: (value: string) => void
  /** Legacy `class` at the call site; applied to the component's own root element. */
  className?: string
}

/** The up/down chevrons legacy filter selects show while nothing is filtered. */
export function SelectorIcon() {
  return (
    <svg className="h-5 w-5 text-gray-400" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
      <path fillRule="evenodd" d="M10 3a1 1 0 01.707.293l3 3a1 1 0 01-1.414 1.414L10 5.414 7.707 7.707a1 1 0 01-1.414-1.414l3-3A1 1 0 0110 3zm-3.707 9.293a1 1 0 011.414 0L10 14.586l2.293-2.293a1 1 0 011.414 1.414l-3 3a1 1 0 01-1.414 0l-3-3a1 1 0 010-1.414z" clipRule="evenodd" />
    </svg>
  )
}

/** Legacy `components/controls/FilterSelect.vue`. */
export function FilterSelect({ value, onChange, items, onCommit, className }: FilterSelectProps) {
  const strings = useStrings()
  const [showMenu, setShowMenu] = useState(false)
  const wrapperRef = useRef<HTMLDivElement>(null)
  useClickOutside(wrapperRef, () => setShowMenu(false))
  const selectedText = (value && items.find((i) => i.value === value)?.text) || ''

  const clearSelected = () => {
    onChange('all')
    setShowMenu(false)
    onCommit?.('all')
  }
  const clickedOption = (val: string) => {
    setShowMenu(false)
    if (value === val) return
    onChange(val)
    onCommit?.(val)
  }

  return (
    <div ref={wrapperRef} className={cn('relative', className)}>
      <div className="relative h-9">
        <button type="button" className="relative w-full h-full border border-gray-500 hover:border-gray-400 rounded-sm shadow-xs pl-3 pr-3 py-0 text-left focus:outline-hidden cursor-pointer" aria-haspopup="menu" aria-expanded={showMenu} onClick={(e) => (e.preventDefault(), setShowMenu(!showMenu))}>
          <span className="flex items-center justify-between">
            <span className="block truncate text-xs">{selectedText}</span>
          </span>
        </button>
        {value === 'all' ? (
          <span className="ml-3 absolute inset-y-0 right-0 flex items-center pr-2 pointer-events-none">
            <SelectorIcon />
          </span>
        ) : (
          <button type="button" aria-label={strings.ButtonClearFilter} className="ml-3 absolute inset-y-0 right-0 flex items-center pr-2 cursor-pointer text-gray-400 hover:text-gray-300" onMouseDown={(e) => e.stopPropagation()} onMouseUp={(e) => e.stopPropagation()} onClick={(e) => (e.stopPropagation(), e.preventDefault(), clearSelected())}>
            <span className="material-symbols" style={{ fontSize: '1.1rem' }}>
              close
            </span>
          </button>
        )}
      </div>

      <div style={showMenu ? undefined : { display: 'none' }} className="absolute z-10 mt-1 w-full bg-bg border border-black-200 shadow-lg max-h-96 rounded-md py-1 text-sm ring-1 ring-black/5 overflow-auto focus:outline-hidden">
        <ul className="h-full w-full" role="menu">
          {items.map((item) => (
            <li key={item.value} className={cn('select-none relative py-2 pr-9 cursor-pointer hover:bg-white/5', item.value === value ? 'bg-white/5 text-yellow-400' : 'text-gray-200 hover:text-white')} role="menuitem" onClick={() => clickedOption(item.value)}>
              <div className="flex items-center justify-between">
                <span className="font-normal ml-3 block truncate">{item.text}</span>
              </div>
              {/* selected checkmark icon */}
              {item.value === value && (
                <div className="absolute inset-y-0 right-2 h-full flex items-center pointer-events-none">
                  <span className="material-symbols text-base text-yellow-400">check</span>
                </div>
              )}
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}
