import { cn } from '@/lib/cn'
import './ToggleBtns.css'

export interface ToggleBtnsProps<T extends string | number> {
  value: T
  onChange: (value: T) => void
  items: { text: string; value: T }[]
  disabled?: boolean
  className?: string
}

/** Legacy `ui/ToggleBtns.vue`: a segmented button group. */
export function ToggleBtns<T extends string | number>({ value, onChange, items, disabled, className }: ToggleBtnsProps<T>) {
  return (
    <div className={cn('inline-flex toggle-btn-wrapper shadow-md', className)}>
      {items.map((item) => (
        <button
          key={item.value}
          type="button"
          disabled={disabled}
          className={cn('toggle-btn outline-hidden relative border border-gray-600 px-4 py-1', item.value === value && 'selected')}
          onClick={(e) => {
            e.stopPropagation()
            onChange(item.value)
          }}
        >
          {item.text}
        </button>
      ))}
    </div>
  )
}
