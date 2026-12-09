import type { CSSProperties, MouseEvent } from 'react'
import { cn } from '@/lib/cn'
import { updateUserSettings, useUserSettings } from '@/stores/user-settings'

const availableSizes = [60, 80, 100, 120, 140, 160, 180, 200, 220]
const prevent = (e: MouseEvent) => e.preventDefault()

/** Legacy `widgets/CoverSizeWidget.vue`: the bookshelf's floating cover size stepper. */
export function CoverSizeWidget({ className, style }: { className?: string; style?: CSSProperties }) {
  // Legacy kept the index of the stored size; an unknown size gave -1 (no number shown) until the next step
  const selectedSizeIndex = availableSizes.indexOf(useUserSettings((s) => s.settings.bookshelfCoverSize))
  const bookCoverWidth = availableSizes[selectedSizeIndex]
  const step = (delta: number) => updateUserSettings({ bookshelfCoverSize: availableSizes[Math.min(availableSizes.length - 1, Math.max(0, selectedSizeIndex + delta))] })

  return (
    <div className={className} style={style}>
      <div aria-hidden="true" className="rounded-full py-1 bg-primary px-2 border border-black-100 text-center flex items-center box-shadow-md" onMouseDown={prevent} onMouseUp={prevent}>
        <span className={cn('material-symbols', selectedSizeIndex === 0 ? 'text-gray-400' : 'hover:text-yellow-300 cursor-pointer')} style={{ fontSize: '0.9rem' }} onMouseDown={prevent} onClick={() => step(-1)} aria-label="Decrease Cover Size" role="button">
          &#xe15b;
        </span>
        <p className="px-2 font-mono" style={{ fontSize: '1rem' }}>
          {bookCoverWidth}
        </p>
        <span className={cn('material-symbols', selectedSizeIndex === availableSizes.length - 1 ? 'text-gray-400' : 'hover:text-yellow-300 cursor-pointer')} style={{ fontSize: '0.9rem' }} onMouseDown={prevent} onClick={() => step(1)} aria-label="Increase Cover Size" role="button">
          &#xe145;
        </span>
      </div>
    </div>
  )
}
