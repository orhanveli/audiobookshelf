import { queryOptions, useQuery } from '@tanstack/react-query'
import { api } from '@/lib/http'
import { qk } from './keys'
import type { ItemPageLibraryItem } from './types/item-page'

/** The item page's request params (legacy `pages/item/_id/index.vue` asyncData). */
export const itemPageParams = { expanded: 1, include: 'downloads,rssfeed,share' } as const

/**
 * The item page's query. The route fetches it fresh on every navigation (legacy asyncData); the page reads that entry
 * without refetching on mount, and socket `item_updated` writes it through the global prefix write.
 */
export function itemPageQuery(id: string) {
  return queryOptions({ queryKey: qk.item(id, itemPageParams), queryFn: () => api.get<ItemPageLibraryItem>(`/api/items/${id}`, { query: { ...itemPageParams } }), staleTime: Infinity })
}

export function useItemPageItem(id: string) {
  return useQuery(itemPageQuery(id))
}
