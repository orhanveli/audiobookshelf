import { useQuery } from '@tanstack/react-query'
import { api } from '@/lib/http'
import { qk } from './keys'
import type { SearchProviders } from './types/misc'

/** Legacy `scanners/fetchProviders`: `GET /api/search/providers`, loaded once (socket `custom_metadata_provider_*` invalidates). */
export function useSearchProviders() {
  return useQuery({
    queryKey: qk.searchProviders(),
    queryFn: async (): Promise<SearchProviders> => {
      const res = await api.get<{ providers?: Partial<SearchProviders> }>('/api/search/providers')
      return { books: res.providers?.books ?? [], booksCovers: res.providers?.booksCovers ?? [], podcasts: res.providers?.podcasts ?? [] }
    },
    staleTime: Infinity
  })
}
