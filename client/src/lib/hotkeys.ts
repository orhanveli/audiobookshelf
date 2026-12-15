import { useEffect } from 'react'
import { usePlayerStore } from '@/stores/player'
import { useUiStore } from '@/stores/ui'
import { bus } from './bus'
import { Hotkeys, KeyNames, type HotkeyName } from './constants'

const inputTags = ['input', 'select', 'button', 'textarea', 'trix-editor']
const inGroup = (group: Record<string, string>, name: string): name is HotkeyName => Object.values(group).includes(name)

/** Legacy `getHotkeyName`: the key name from `KeyNames`, prefixed `Shift-` with shift held; `null` for other keys. */
function hotkeyName(e: KeyboardEvent): string | null {
  const keyName = KeyNames[e.keyCode || e.which]
  if (!keyName) return null
  return e.shiftKey ? 'Shift-' + keyName : keyName
}

/**
 * Legacy `layouts/default.vue` `keyDown` on window (bubble phase): ignored while an input, select, button, textarea,
 * trix editor or open menu has focus; then the first tier whose group holds the key takes it, in legacy order: open modal, open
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
      // A Radix menu moves focus to a div; legacy menus keep it on a button, which this guard skips (P4-R41).
      if (active && (inputTags.includes(active.tagName.toLowerCase()) || active.closest('[role="menu"]'))) return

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
