import type { RefObject } from 'react'
import { useLibrary } from '@/api/libraries'
import type { FilterData, FilterDataEntity } from '@/api/types/library'
import type { LibraryItem } from '@/api/types/library-item'
import { ApiError } from '@/lib/http'
import { useLibraryStore } from '@/stores/library'
import type { EditItemTab } from '@/stores/ui'

/** What the edit modal gives every tab (legacy props `libraryItem`, `processing.sync`, `@close`, `@selectTab`). */
export interface ItemEditTabProps {
  libraryItem: LibraryItem
  processing: boolean
  setProcessing: (processing: boolean) => void
  onClose: () => void
  onSelectTab: (tab: EditItemTab) => void
}

/** Legacy `error.response.data` when it is text, else `fallback`. */
export const errorText = (error: unknown, fallback = ''): string => (error instanceof ApiError && typeof error.data === 'string' && error.data) || fallback

/** Shared logic of legacy `widgets/BookDetailsEdit.vue` and `widgets/PodcastDetailsEdit.vue`. */

/** The current library's filter data (legacy `libraries.filterData`). */
export function useFilterData(): Partial<FilterData> {
  const currentLibraryId = useLibraryStore((s) => s.currentLibraryId)
  return useLibrary(currentLibraryId).data?.filterdata ?? {}
}

/** Legacy `stringArrayEqual`: same length and every item of `a` is in `b`. */
export function stringArrayEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false
  return a.every((item) => b.includes(item))
}

/** Legacy BookDetailsEdit `objectArrayEqual`: by index, every key of the new item equals the old item's. */
export function objectArrayEqual(a: unknown, b: unknown): boolean {
  if (!Array.isArray(a) || !Array.isArray(b)) {
    console.error(a, b)
    throw new Error('Invalid arrays passed in')
  }
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    const item1 = a[i] as Record<string, unknown> | null
    const item2 = b[i] as Record<string, unknown> | null
    if (!item1 || !item2) return false
    for (const key in item1) if (item1[key] !== item2[key]) return false
  }
  return true
}

/**
 * Legacy `checkForChanges` metadata loop: a key cleared or first set, a string array that differs, an object array
 * that differs, or any other truthy value that is loosely unequal (`!=`, intentional) goes in.
 */
export function changedMetadata(details: Record<string, unknown>, old: Record<string, unknown>, opts: { stringArrayKeys: string[]; objectArrayKeys?: string[] }): Record<string, unknown> {
  const metadata: Record<string, unknown> = {}
  for (const key in details) {
    const newValue = details[key]
    const oldValue = old[key]
    if ((!newValue && oldValue) || (newValue && !oldValue)) {
      metadata[key] = newValue
    } else if (opts.stringArrayKeys.includes(key)) {
      if (!stringArrayEqual(newValue as string[], oldValue as string[])) metadata[key] = [...(newValue as string[])]
    } else if (opts.objectArrayKeys?.includes(key)) {
      if (!objectArrayEqual(newValue, oldValue)) metadata[key] = (newValue as object[]).map((v) => ({ ...v }))
    } else if (newValue && newValue != oldValue) {
      metadata[key] = newValue
    }
  }
  return metadata
}

/** Legacy `checkForChanges` payload: `metadata` when any key changed, `tags` when they differ. */
export function buildUpdatePayload(metadata: Record<string, unknown>, newTags: string[], oldTags: string[]): { updatePayload: { metadata?: Record<string, unknown>; tags?: string[] }; hasChanges: boolean } {
  const updatePayload: { metadata?: Record<string, unknown>; tags?: string[] } = {}
  if (Object.keys(metadata).length) updatePayload.metadata = metadata
  if (!stringArrayEqual(newTags, oldTags)) updatePayload.tags = [...newTags]
  return { updatePayload, hasChanges: !!Object.keys(updatePayload).length }
}

/** Text typed in a chip input but not entered yet (the input inside `wrapper`). */
export function pendingChipText(wrapper: RefObject<HTMLElement | null>): string {
  return wrapper.current?.querySelector<HTMLInputElement>('input.abs-multi-select-input')?.value ?? ''
}

/** Legacy `MultiSelect.forceBlur` → `submitForm` on pending text: a known item toggles, a new one is appended once. */
export function applyPendingString(list: string[], items: readonly string[], text: string): string[] {
  const cleaned = text.trim()
  if (!cleaned) return list
  if (items.includes(cleaned)) return list.includes(cleaned) ? list.filter((i) => i !== cleaned) : [...list, cleaned]
  return list.includes(cleaned) ? list : [...list, cleaned]
}

/** Legacy `MultiSelectQueryInput.forceBlur` → `submitForm`: a known entity toggles by id, a new name is appended as `new-<timestamp>`. */
export function applyPendingEntity<T extends { id: string; name: string }>(list: T[], entities: readonly FilterDataEntity[], text: string): (T | FilterDataEntity)[] {
  const cleaned = text.trim()
  if (!cleaned) return list
  const match = entities.find((e) => e.name === cleaned)
  if (match) return list.some((i) => i.id === match.id) ? list.filter((i) => i.id !== match.id) : [...list, { id: match.id, name: match.name }]
  return list.some((i) => i.name === cleaned) ? list : [...list, { id: `new-${Date.now()}`, name: cleaned }]
}

/** Blurs the focused element when it is inside `root` (legacy `forceBlur`: inputs commit and trim on blur). */
export function blurWithin(root: HTMLElement | null): void {
  const active = document.activeElement
  if (root && active instanceof HTMLElement && root.contains(active)) active.blur()
}

/** Legacy `trim-whitespace` inputs trim on blur; `getDetails` blurs first, so the values it reads are trimmed. */
export function trimFields<T extends object>(details: T, keys: (keyof T)[]): T {
  const copy = { ...details }
  for (const key of keys) {
    const v = copy[key]
    if (typeof v === 'string') copy[key] = v.trim() as T[keyof T]
  }
  return copy
}
