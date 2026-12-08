import { useState, type KeyboardEvent, type RefObject } from 'react'

export interface MenuKeyboardNavigationOptions<T> {
  /** The items the menu shows (legacy `itemsToShow`). */
  items: T[]
  /** Enter on a highlighted item (legacy `clickedOption`). */
  onSelect: (e: KeyboardEvent, item: T) => void
  /** Enter with nothing highlighted (legacy `submitForm`). */
  onSubmit?: () => void
  /** The scrolling list whose `li` children are the items, kept scrolled to the highlighted one (legacy `ref="menu"`). */
  menuRef?: RefObject<HTMLElement | null>
}

/** Port of legacy `mixins/menuKeyboardNavigation.js`. */
export function useMenuKeyboardNavigation<T>({ items, onSelect, onSubmit, menuRef }: MenuKeyboardNavigationOptions<T>) {
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null)

  const recalcScroll = (index: number) => {
    const menu = menuRef?.current
    const selectedItem = menu?.querySelectorAll('li')[index]
    if (!menu || !selectedItem) return
    const menuHeight = menu.offsetHeight
    const itemTop = selectedItem.offsetTop
    const itemBottom = itemTop + selectedItem.offsetHeight
    if (itemBottom > menu.scrollTop + menuHeight) {
      menu.scrollTop = itemBottom - menuHeight + parseFloat(window.getComputedStyle(menu).paddingBottom)
    } else if (itemTop < menu.scrollTop) {
      menu.scrollTop = itemTop - parseFloat(window.getComputedStyle(menu).paddingTop)
    }
  }

  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      if (!items.length) return
      let next: number
      if (event.key === 'ArrowDown') next = selectedIndex === null ? 0 : Math.min(selectedIndex + 1, items.length - 1)
      else next = selectedIndex === null ? items.length - 1 : Math.max(selectedIndex - 1, 0)
      setSelectedIndex(next)
      recalcScroll(next)
    } else if (event.key === 'Enter') {
      event.preventDefault()
      if (selectedIndex !== null && selectedIndex < items.length) onSelect(event, items[selectedIndex])
      else onSubmit?.()
    } else {
      setSelectedIndex(null)
    }
  }

  const isItemSelected = (item: T) => selectedIndex !== null && items[selectedIndex] === item

  return { selectedIndex, setSelectedIndex, handleKeyDown, isItemSelected }
}
