import { fireEvent, renderHook, screen, waitFor } from '@testing-library/react'
import { useState, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { LibraryItem } from '@/api/types/library-item'
import { EditSeriesInputInnerModal } from '@/components/modals/EditSeriesInputInnerModal'
import { Modal } from '@/components/modals/Modal'
import { Dropdown } from '@/components/ui/Dropdown'
import { MoreMenu } from '@/components/widgets/MoreMenu'
import { renderWithProviders } from '@/test/render'
import { usePlayerStore } from '@/stores/player'
import { useUiStore } from '@/stores/ui'
import { bus } from './bus'
import { useHotkeys } from './hotkeys'

const player = vi.fn()
const modal = vi.fn()
const reader = vi.fn()
const offs: (() => void)[] = []

beforeEach(() => {
  offs.push(bus.on('player-hotkey', player), bus.on('modal-hotkey', modal), bus.on('reader-hotkey', reader))
  renderHook(() => useHotkeys())
})
afterEach(() => {
  offs.splice(0).forEach((off) => off())
  player.mockReset()
  modal.mockReset()
  reader.mockReset()
})

const stream = () => usePlayerStore.setState({ streamLibraryItem: { id: 'li1' } as LibraryItem })
const press = (keyCode: number, init: KeyboardEventInit = {}, target: Window | Element = window) => fireEvent.keyDown(target, { keyCode, ...init })

test('Space with a stream and no modal goes to the player', () => {
  stream()
  press(32)
  expect(player).toHaveBeenCalledWith('Space')
})

test('Escape with a modal open goes to the modal', () => {
  stream()
  useUiStore.getState().pushModal('m1')
  press(27)
  expect(modal).toHaveBeenCalledWith('Escape')
  expect(player).not.toHaveBeenCalled()
})

test('Space with a modal open still goes to the player (Space is not a modal hotkey)', () => {
  stream()
  useUiStore.getState().pushModal('m1')
  press(32)
  expect(modal).not.toHaveBeenCalled()
  expect(player).toHaveBeenCalledWith('Space')
})

test('keys typed into a text input are ignored', () => {
  stream()
  const input = document.createElement('input')
  document.body.appendChild(input)
  input.focus()
  press(32, {}, input)
  expect(player).not.toHaveBeenCalled()
  input.remove()
})

test('Escape while items are selected clears the selection', () => {
  stream()
  useUiStore.getState().toggleMediaItemSelected({ id: 'li1', mediaType: 'book' })
  press(27)
  expect(useUiStore.getState().selectedMediaItems).toEqual([])
  expect(player).not.toHaveBeenCalled()
})

test('Shift+ArrowUp is Shift-ArrowUp', () => {
  stream()
  press(38, { shiftKey: true })
  expect(player).toHaveBeenCalledWith('Shift-ArrowUp')
})

test('ArrowRight with the reader open goes to the reader', () => {
  stream()
  useUiStore.setState({ reader: { libraryItem: { id: 'li1' } as LibraryItem, keepProgress: true, fileId: null } })
  press(39)
  expect(reader).toHaveBeenCalledWith('ArrowRight')
  expect(player).not.toHaveBeenCalled()
})

// With Radix layers mounted. A browser runs microtasks between listeners, so React commits a close before a later
// listener runs; jsdom's synthetic dispatch does not, and the flushSync setters stand in for that.
function ModalWith({ children, onClose }: { children?: ReactNode; onClose?: () => void }) {
  const [open, setOpen] = useState(true)
  const close = (v: boolean) => {
    if (!v) onClose?.()
    flushSync(() => setOpen(v))
  }
  return (
    <Modal name="outer" ariaLabel="Outer" open={open} onOpenChange={close}>
      {children}
    </Modal>
  )
}
const menuPick = <Dropdown label="Pick" value="one" items={['one', 'two']} onChange={() => {}} />
const openMenu = async () => {
  fireEvent.pointerDown(await screen.findByRole('button', { name: 'Pick: one' }), { button: 0, ctrlKey: false })
  return screen.findByRole('menu')
}
const keyOn = (key: string, keyCode: number) => fireEvent.keyDown(document.activeElement ?? document.body, { key, keyCode })

test('Escape in a menu inside a modal closes only the menu; the next closes the modal', async () => {
  const onClose = vi.fn()
  renderWithProviders(<ModalWith onClose={onClose}>{menuPick}</ModalWith>)
  await openMenu()
  keyOn('Escape', 27)
  await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument())
  expect(onClose).not.toHaveBeenCalled()
  keyOn('Escape', 27)
  expect(onClose).toHaveBeenCalledTimes(1)
})

// P4-R41: legacy menus keep focus on a button, so its button guard skips player hotkeys while a menu is open.
test('ArrowDown in an open menu while streaming moves the highlight and leaves the volume alone', async () => {
  stream()
  renderWithProviders(menuPick)
  const menu = await openMenu()
  keyOn('ArrowDown', 40)
  await waitFor(() => expect(menu.querySelector('[data-highlighted]')).not.toBeNull())
  expect(player).not.toHaveBeenCalled()
})

// P4-R43: legacy's card more menu opens from a div and keeps focus on body, so the player still gets the keys there.
test('ArrowDown in a menu opened from a div (card more menu) while streaming goes to the player', async () => {
  stream()
  renderWithProviders(
    <MoreMenu items={[{ text: 'One', func: 'one' }]} open onOpenChange={() => {}} onAction={() => {}}>
      <div aria-label="More">more</div>
    </MoreMenu>
  )
  const item = await screen.findByRole('menuitem', { name: 'One' })
  item.focus()
  keyOn('ArrowDown', 40)
  expect(player).toHaveBeenCalledWith('ArrowDown')
})

// In a browser an Escape closes the menu before the window listener runs: the trigger has lost `aria-controls`, while
// the menu, still animating out, keeps focus. jsdom unmounts it at once, so the test sets that state up by hand.
test('a key in a closing button-opened menu (trigger without aria-controls) does not reach the player', async () => {
  stream()
  renderWithProviders(
    <MoreMenu items={[{ text: 'One', func: 'one' }]} open onOpenChange={() => {}} onAction={() => {}}>
      <button type="button">more</button>
    </MoreMenu>
  )
  const item = await screen.findByRole('menuitem', { name: 'One' })
  screen.getByRole('button', { name: 'more' }).removeAttribute('aria-controls')
  item.focus()
  keyOn('Escape', 27)
  expect(player).not.toHaveBeenCalled()
})

test('a menu labelled by an element inside itself has no trigger: the key goes to the player (no endless walk)', () => {
  stream()
  const menu = document.createElement('div')
  menu.setAttribute('role', 'menu')
  menu.setAttribute('aria-labelledby', 'menu-heading')
  menu.innerHTML = '<h2 id="menu-heading">Menu</h2><div tabindex="0">One</div>'
  document.body.appendChild(menu)
  const item = menu.querySelector<HTMLElement>('[tabindex]')!
  item.focus()
  keyOn('ArrowDown', 40)
  expect(player).toHaveBeenCalledWith('ArrowDown')
  menu.remove()
})

test('Escape in an open menu while streaming closes the menu, not the player', async () => {
  stream()
  renderWithProviders(menuPick)
  await openMenu()
  keyOn('Escape', 27)
  await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument())
  expect(player).not.toHaveBeenCalled()
})

test('Escape in an open menu with a batch selection closes the menu', async () => {
  useUiStore.getState().toggleMediaItemSelected({ id: 'li1', mediaType: 'book' })
  renderWithProviders(menuPick)
  await openMenu()
  keyOn('Escape', 27)
  await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument())
})

test('one Escape in the inner series modal closes only it (legacy innerModalOpen)', async () => {
  const onOuterClose = vi.fn()
  function Inner() {
    const [open, setOpen] = useState(true)
    const [series, setSeries] = useState<{ id: string; name: string; sequence: string } | null>({ id: 's1', name: 'Series', sequence: '1' })
    return <EditSeriesInputInnerModal open={open} onOpenChange={(v) => flushSync(() => setOpen(v))} selectedSeries={series} onSelectedSeriesChange={setSeries as never} existingSeriesNames={[]} originalSeriesSequence="1" onSubmit={() => {}} />
  }
  renderWithProviders(
    <ModalWith onClose={onOuterClose}>
      <Inner />
    </ModalWith>
  )
  const inner = await screen.findByRole('dialog', { name: 'Series' })
  ;(document.activeElement as HTMLElement | null)?.blur()
  keyOn('Escape', 27)
  expect(inner).not.toBeInTheDocument()
  expect(onOuterClose).not.toHaveBeenCalled()
  expect(screen.getByRole('dialog', { name: 'Outer' })).toBeInTheDocument()
})
