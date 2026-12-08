import { useQuery } from '@tanstack/react-query'
import { api } from '@/lib/http'
import { qk } from './keys'
import { queryClient } from './query-client'
import type { LibraryItem } from './types/library-item'

export interface LibraryItemParams {
  expanded?: 1
  include?: string
}

/** `GET /api/items/:id?<params>`; the item page uses `{ expanded: 1, include: 'downloads,rssfeed,share' }`. */
export function useLibraryItem(id: string, params?: LibraryItemParams) {
  return useQuery({ queryKey: qk.item(id, params as Record<string, unknown> | undefined), queryFn: () => api.get<LibraryItem>(`/api/items/${id}`, { query: { ...params } }) })
}

/** Writes an item to every cached variant of it (prefix write; see `qk`). */
export function setLibraryItemInCache(item: LibraryItem): void {
  queryClient.setQueriesData({ queryKey: ['items', item.id] }, item)
}
