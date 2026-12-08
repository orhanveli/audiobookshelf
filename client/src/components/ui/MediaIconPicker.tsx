import { useState } from 'react'
import { cn } from '@/lib/cn'
import { libraryIcons } from '@/lib/constants'
import { LibraryIcon } from './LibraryIcon'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from './shadcn/dropdown-menu'

/** Legacy `ui/MediaIconPicker.vue`: a grid of library icons. */
export function MediaIconPicker({ value, onChange, disabled, label = 'Icon', className }: { value: string | null | undefined; onChange: (icon: string) => void; disabled?: boolean; label?: string; className?: string }) {
  const [showMenu, setShowMenu] = useState(false)
  const selected = value || 'database'
  const selectedItem = libraryIcons.find((i) => i === selected) || 'audiobookshelf'
  return (
    <div className={cn('relative w-full h-9', className)}>
      <p className="text-sm font-semibold">{label}</p>
      <DropdownMenu open={showMenu} onOpenChange={setShowMenu}>
        <DropdownMenuTrigger asChild disabled={disabled}>
          <button type="button" aria-label={`${label}: ${selectedItem}`} className="relative h-full w-full border border-gray-600 rounded-sm shadow-xs pl-3 pr-3 text-left focus:outline-hidden cursor-pointer bg-primary text-gray-100 hover:text-gray-200">
            <LibraryIcon icon={selectedItem} />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent sideOffset={-1} alignOffset={-72} className="transition-menu z-60 bg-primary border border-black-200 shadow-lg max-h-56 w-48 rounded-md py-1 overflow-auto focus:outline-hidden sm:text-sm">
          <div className="flex justify-center items-center flex-wrap">
            {libraryIcons.map((icon) => (
              <DropdownMenuItem key={icon} aria-label={icon} className="p-2 group" onSelect={() => !disabled && onChange(icon)}>
                <span className={`abs-icons text-xl text-white/80 hover:text-white/100 group-data-highlighted:text-white/100 cursor-pointer icon-${icon}`} />
              </DropdownMenuItem>
            ))}
          </div>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}
