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
 * Legacy `layouts/default.vue` `keyDown` on window (capture phase): ignored while an input, select, button, textarea or trix editor has
 * focus; then the first tier whose group holds the key takes it, in legacy order: open modal, open reader, batch
 * selection (Escape clears it), playing media.
 */
export function useHotkeys(): void {
  useEffect(() => {
    const keyDown = (e: KeyboardEvent) => {
      const name = hotkeyName(e)
      if (!name) return
      const active = document.activeElement
      if (active && inputTags.includes(active.tagName.toLowerCase())) return

      const ui = useUiStore.getState()
      if (ui.modalStack.length && inGroup(Hotkeys.Modal, name)) {
        bus.emit('modal-hotkey', name)
        e.preventDefault()
        return
      }
      if (ui.reader && inGroup(Hotkeys.EReader, name)) {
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
    // Capture phase: runs before Radix's document listener closes a dialog on Escape, so the modal tier still sees it open.
    window.addEventListener('keydown', keyDown, { capture: true })
    return () => window.removeEventListener('keydown', keyDown, { capture: true })
  }, [])
}
