import { QueryClient } from '@tanstack/react-query'

/** Legacy never retried or refetched on focus/reconnect; keeping request counts comparable. */
export function createQueryClient(): QueryClient {
  return new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false, refetchOnReconnect: false }, mutations: { retry: false } } })
}

export const queryClient = createQueryClient()
