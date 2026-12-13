import { queryOptions } from '@tanstack/react-query'
import { api } from '@/lib/http'
import type { AuthorWithItems } from './types/collections'

/** Task 8 keys under the `authors` root. */
export const authorKeys = {
  author: (id: string) => ['authors', id] as const
}

/** The author page's entry (`?include=items,series`); fetched fresh by the route on every visit. */
export function authorQuery(id: string) {
  return queryOptions({ queryKey: authorKeys.author(id), queryFn: () => api.get<AuthorWithItems>(`/api/authors/${id}?include=items,series`), staleTime: Infinity })
}
