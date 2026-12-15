import { useEffect } from 'react'
import { usePlayerStore } from '@/stores/player'
import { useUiStore } from '@/stores/ui'
import { bus } from './bus'
import { Hotkeys, KeyNames, type HotkeyName } from './constants'

const inputTags = ['input', 'select', 'button', 'textarea', 'trix-editor']
const inGroup = (group: Record<string, string>, name: string): name is HotkeyName => Object.values(group).includes(name)

/**
 * The element that opened the menu holding `el`, the outermost one when menus nest. Radix labels a menu by its trigger's
 * id (`aria-labelledby`); the trigger's `aria-controls` is no help, it goes as soon as an Escape starts closing the menu.
 */
function menuTrigger(el: Element): Element | null {
  let trigger: Element | null = null
  for (let menu = el.closest('[role="menu"]'); menu; menu = trigger?.closest('[role="menu"]') ?? null) {
    const label = document.getElementById(menu.getAttribute('aria-labelledby') ?? '')
    // A label inside the menu (a heading) is no trigger, and following it would find the same menu forever.
    trigger = label && !menu.contains(label) ? label : null
  }
  return trigger
}

/** Legacy `getHotkeyName`: the key name from `KeyNames`, prefixed `Shift-` with shift held; `null` for other keys. */
export function hotkeyName(e: KeyboardEvent): string | null {
  const keyName = KeyNames[e.keyCode || e.which]
  if (!keyName) return null
  return e.shiftKey ? 'Shift-' + keyName : keyName
}

/**
 * Legacy `layouts/default.vue` `keyDown` on window (bubble phase): ignored while an input, select, button, textarea,
 * trix editor or a menu opened from a button has focus; then the first tier whose group holds the key takes it, in legacy order: open modal, open
 * reader, batch selection (Escape clears it), playing media.
 *
 * The port adds a capture-phase listener that only records whether a modal or the reader was open at keydown. Radix
 * layers handle the key in between (a dialog may close itself on Escape), and the tier is picked from that record, so
 * an Escape that closed a modal still lands in the modal tier, as in legacy, where the modal was still open.
 */
export function useHotkeys(): void {
  useEffect(() => {
    let atKeyDown = { modal: false, reader: false }
    const record = () => {
      const ui = useUiStore.getState()
      atKeyDown = { modal: ui.modalStack.length > 0, reader: !!ui.reader }
    }
    const keyDown = (e: KeyboardEvent) => {
      const name = hotkeyName(e)
      if (!name) return
      const active = document.activeElement
      // Radix moves focus into an open menu. Legacy kept it on the menu's trigger: skipped when that is a button (P4-R41),
      // not for the card more menu, which opens from a div (P4-R43).
      if (active && (inputTags.includes(active.tagName.toLowerCase()) || menuTrigger(active)?.tagName === 'BUTTON')) return

      const ui = useUiStore.getState()
      if (atKeyDown.modal && inGroup(Hotkeys.Modal, name)) {
        bus.emit('modal-hotkey', name)
        e.preventDefault()
        return
      }
      if (atKeyDown.reader && inGroup(Hotkeys.EReader, name)) {
        bus.emit('reader-hotkey', name)
        e.preventDefault()
        return
      }
      if (ui.selectedMediaItems.length && name === 'Escape') {
        ui.resetSelectedMediaItems()
        e.preventDefault()
        return
      }
      if (usePlayerStore.getState().streamLibraryItem && inGroup(Hotkeys.AudioPlayer, name)) {
        bus.emit('player-hotkey', name)
        e.preventDefault()
      }
    }
    window.addEventListener('keydown', record, { capture: true })
    window.addEventListener('keydown', keyDown)
    return () => {
      window.removeEventListener('keydown', record, { capture: true })
      window.removeEventListener('keydown', keyDown)
    }
  }, [])
}
