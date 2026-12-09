import { fireEvent, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { LibraryItem } from '@/api/types/library-item'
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
