import { expect, test } from 'vitest'
import type { LibraryItem } from '@/api/types/library-item'
import { useUiStore } from './ui'

const item = { id: 'li1' } as LibraryItem

test('two global modals open at once stay open independently', () => {
  const { openGlobalModal, closeGlobalModal } = useUiStore.getState()
  openGlobalModal({ kind: 'editItem', libraryItem: item, tab: 'cover' })
  openGlobalModal({ kind: 'rawCover', url: '/x' })
  expect(useUiStore.getState().modals.editItem).toEqual({ kind: 'editItem', libraryItem: item, tab: 'cover' })
  expect(useUiStore.getState().modals.rawCover?.url).toBe('/x')

  closeGlobalModal('rawCover')
  expect(useUiStore.getState().modals.rawCover).toBeUndefined()
  expect(useUiStore.getState().modals.editItem).toBeDefined()
})

test('toggleMediaItemSelected adds then removes', () => {
  const selected = { id: 'li1', mediaType: 'book' as const }
  useUiStore.getState().toggleMediaItemSelected(selected)
  expect(useUiStore.getState().selectedMediaItems).toEqual([selected])
  useUiStore.getState().toggleMediaItemSelected(selected)
  expect(useUiStore.getState().selectedMediaItems).toEqual([])
})

test('setMediaItemSelected is idempotent', () => {
  const selected = { id: 'li1', mediaType: 'book' as const }
  useUiStore.getState().setMediaItemSelected(selected, true)
  useUiStore.getState().setMediaItemSelected(selected, true)
  expect(useUiStore.getState().selectedMediaItems).toHaveLength(1)
  useUiStore.getState().setMediaItemSelected(selected, false)
  expect(useUiStore.getState().selectedMediaItems).toHaveLength(0)
})
