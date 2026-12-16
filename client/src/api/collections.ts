import { queryOptions } from '@tanstack/react-query'
import { api } from '@/lib/http'
import { qk } from './keys'
import type { ExpandedCollection } from './types/collections'
import type { Collection } from './types/misc'

/** Task 8 keys under the `collections` root. */
export const collectionKeys = {
  collection: (id: string) => ['collections', id] as const
}

/**
 * The collection page's entry (legacy `libraries.collections` held it after asyncData). The route fetches it fresh on
 * every visit; the page keeps it current from socket `collection_updated`.
 */
export function collectionQuery(id: string) {
  return queryOptions({ queryKey: collectionKeys.collection(id), queryFn: () => api.get<ExpandedCollection>(`/api/collections/${id}?include=rssfeed`), staleTime: Infinity })
}

/** `GET /api/libraries/:id/collections` (legacy `setCollections` only when `results` is present). */
export function libraryCollectionsQuery(libraryId: string) {
  return queryOptions({
    queryKey: qk.libraryCollections(libraryId),
    queryFn: async () => (await api.get<{ results?: Collection[] }>(`/api/libraries/${libraryId}/collections`)).results ?? [],
    staleTime: Infinity
  })
}
