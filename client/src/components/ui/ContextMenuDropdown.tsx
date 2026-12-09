import { useState, type ReactNode } from 'react'
import { cn } from '@/lib/cn'
import { useStrings } from '@/lib/i18n'
import { LoadingSpinner } from '../widgets/LoadingSpinner'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from './shadcn/dropdown-menu'

export interface ContextMenuItem {
  text: string
  action?: string
  data?: unknown
  subitems?: { text: string; action: string; data?: unknown }[]
}

export interface ContextMenuDropdownProps {
  items: ContextMenuItem[]
  onAction: (e: { action: string; data?: unknown }) => void
  disabled?: boolean
  iconClass?: string
  menuWidth?: number
  processing?: boolean
  className?: string
  /** Replaces the default "more" button (legacy scoped slot); it must be a single element that takes a ref and props, it becomes the menu trigger. */
  trigger?: (state: { disabled?: boolean; showMenu: boolean; processing?: boolean }) => ReactNode
}

const itemClass = 'flex items-center px-2 py-1.5 hover:bg-white/5 data-highlighted:bg-white/5 text-white text-xs w-full'

/** Legacy `ui/ContextMenuDropdown.vue` on the Radix dropdown menu (submenus open to the side with room, like legacy). */
export function ContextMenuDropdown({ items, onAction, disabled, iconClass = '', menuWidth = 192, processing, className, trigger }: ContextMenuDropdownProps) {
  const strings = useStrings()
  const [showMenu, setShowMenu] = useState(false)
  const submenuWidth = 144
  const click = (action: string | undefined, data?: unknown) => {
    if (disabled || !action) return
    onAction({ action, data })
  }

  return (
    <div className={cn('relative h-9 w-9', className)}>
      <DropdownMenu open={showMenu} onOpenChange={(open) => setShowMenu(!disabled && open)}>
        {processing && !trigger ? (
          <div className="h-full w-full flex items-center justify-center">
            <LoadingSpinner />
          </div>
        ) : (
          <DropdownMenuTrigger asChild disabled={disabled}>
            {trigger ? (
              trigger({ disabled, showMenu, processing })
            ) : (
              <button type="button" className="relative h-full w-full flex items-center justify-center shadow-xs pl-3 pr-3 text-left focus:outline-hidden cursor-pointer text-gray-100 hover:text-gray-200 rounded-full hover:bg-white/5" aria-label={strings.LabelMore}>
                <span className={cn('material-symbols text-2xl', iconClass)}>&#xe5d4;</span>
              </button>
            )}
          </DropdownMenuTrigger>
        )}
        <DropdownMenuContent align="end" sideOffset={4} className="transition-menu z-60 bg-bg border border-black-200 shadow-lg rounded-md py-1 focus:outline-hidden sm:text-sm" style={{ width: menuWidth + 'px' }}>
          {items.map((item, index) =>
            item.subitems ? (
              <DropdownMenuSub key={index}>
                <DropdownMenuSubTrigger className={cn(itemClass, 'cursor-default data-[state=open]:bg-white/5')}>
                  <p>{item.text}</p>
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent sideOffset={0} alignOffset={-5} className="z-60 bg-bg border rounded-b-md rounded-r-md data-[side=left]:rounded-r-none data-[side=left]:rounded-l-md border-black-200 shadow-lg py-1" style={{ width: submenuWidth + 'px' }}>
                  {item.subitems.map((subitem, subindex) => (
                    <DropdownMenuItem key={`subitem-${subindex}`} className={cn(itemClass, 'cursor-pointer')} onSelect={() => click(subitem.action, subitem.data)}>
                      <p>{subitem.text}</p>
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuSubContent>
              </DropdownMenuSub>
            ) : (
              <DropdownMenuItem key={index} className={cn(itemClass, 'cursor-pointer')} onSelect={() => click(item.action)}>
                <p className="text-left">{item.text}</p>
              </DropdownMenuItem>
            )
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}
