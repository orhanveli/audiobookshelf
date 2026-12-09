import { api } from '@/lib/http'
import { encode } from '@/lib/encode'
import { qk } from './keys'
import { queryClient } from './query-client'
import type { CustomMetadataProvider } from './types/config-b'

export type MetadataValueKind = 'genre' | 'tag'

/** `GET /api/genres` or `/api/tags`. */
export async function loadValues(kind: MetadataValueKind): Promise<string[]> {
  const res = await api.get<Record<string, string[] | undefined>>(`/api/${kind}s`)
  return res[`${kind}s`] ?? []
}

/** `POST /api/{genres,tags}/rename` with legacy's body (`{ genre, newGenre }` / `{ tag, newTag }`). */
export async function renameValue(kind: MetadataValueKind, from: string, to: string): Promise<{ numItemsUpdated: number; merged: boolean }> {
  const newKey = kind === 'genre' ? 'newGenre' : 'newTag'
  const res = await api.post<{ numItemsUpdated: number; genreMerged?: boolean; tagMerged?: boolean }>(`/api/${kind}s/rename`, { [kind]: from, [newKey]: to })
  return { numItemsUpdated: res.numItemsUpdated, merged: !!(kind === 'genre' ? res.genreMerged : res.tagMerged) }
}

/** `DELETE /api/{genres,tags}/:encoded`. */
export function removeValue(kind: MetadataValueKind, value: string): Promise<{ numItemsUpdated: number }> {
  return api.delete(`/api/${kind}s/${encode(value)}`)
}

/** `GET /api/custom-metadata-providers`. */
export async function loadCustomProviders(): Promise<CustomMetadataProvider[]> {
  return (await api.get<{ providers: CustomMetadataProvider[] }>('/api/custom-metadata-providers')).providers
}

/** `POST /api/custom-metadata-providers`; the search providers list is refetched. */
export async function addCustomProvider(body: { name: string; url: string; mediaType: 'book'; authHeaderValue: string }): Promise<CustomMetadataProvider> {
  const { provider } = await api.post<{ provider: CustomMetadataProvider }>('/api/custom-metadata-providers', body)
  void queryClient.invalidateQueries({ queryKey: qk.searchProviders() })
  return provider
}

/** `DELETE /api/custom-metadata-providers/:id`; the search providers list is refetched. */
export async function removeCustomProvider(id: string): Promise<void> {
  await api.delete(`/api/custom-metadata-providers/${id}`)
  void queryClient.invalidateQueries({ queryKey: qk.searchProviders() })
}
