import { useRef, useState, type ReactElement } from 'react'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from '../ui/shadcn/dropdown-menu'

export interface MoreMenuItem {
  text: string
  func?: string
  data?: unknown
  subitems?: { text: string; func: string; data?: unknown }[]
}

export interface MoreMenuProps {
  items: MoreMenuItem[]
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Legacy `@action` (`{ func, data }`); the menu closes after it. */
  onAction: (action: { func?: string; data?: unknown }) => void
  /** The more icon: one element that takes a ref and props (it becomes the trigger). */
  children: ReactElement
}

const itemClass = 'flex items-center px-2 py-1.5 hover:bg-white/5 data-highlighted:bg-white/5 text-white text-xs'
const menuWidth = 144
const submenuWidth = 144

/**
 * Legacy `widgets/MoreMenu.vue`, the card more menu. Legacy mounted it on `body` at the icon's bottom-right corner
 * (flipped above or to the left near the window edge); Radix places it there and flips it the same way.
 */
export function MoreMenu({ items, open, onOpenChange, onAction, children }: MoreMenuProps) {
  const triggerRef = useRef<HTMLButtonElement>(null)
  const [iconWidth, setIconWidth] = useState(0)
  const change = (next: boolean) => {
    if (next) setIconWidth(triggerRef.current?.getBoundingClientRect().width ?? 0)
    onOpenChange(next)
  }
  return (
    <DropdownMenu open={open} onOpenChange={change}>
      <DropdownMenuTrigger asChild ref={triggerRef}>
        {children}
      </DropdownMenuTrigger>
      {/* React events bubble out of the portal to the card: keep clicks from opening the item. */}
      <DropdownMenuContent side="bottom" align="start" alignOffset={iconWidth} className="bg-bg rounded-md py-1 border border-black-200 shadow-lg z-50" style={{ width: menuWidth + 'px' }} onClick={(e) => e.stopPropagation()}>
        {items.map((item, index) =>
          item.subitems ? (
            <DropdownMenuSub key={index}>
              <DropdownMenuSubTrigger className={`${itemClass} cursor-default data-[state=open]:bg-white/5`}>
                <p>{item.text}</p>
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent sideOffset={-1.5} className="bg-bg rounded-b-md border border-black-200 py-1 shadow-lg z-50 data-[side=left]:rounded-l-md data-[side=right]:rounded-r-md" style={{ width: submenuWidth + 'px' }} onClick={(e) => e.stopPropagation()}>
                {item.subitems.map((subitem, subindex) => (
                  <DropdownMenuItem key={`subitem-${subindex}`} className={`${itemClass} cursor-pointer`} onSelect={() => onAction({ func: subitem.func, data: subitem.data })}>
                    <p>{subitem.text}</p>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          ) : (
            <DropdownMenuItem key={index} className={`${itemClass} cursor-pointer`} onSelect={() => onAction({ func: item.func })}>
              <p>{item.text}</p>
            </DropdownMenuItem>
          )
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
