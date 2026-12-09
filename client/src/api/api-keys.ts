import { useQuery } from '@tanstack/react-query'
import { api } from '@/lib/http'
import { queryClient } from './query-client'
import type { ApiKey } from './types/config'

export const apiKeyKeys = { list: () => ['apiKeys', 'list'] as const }

/** `GET /api/api-keys`, oldest first. */
export function useApiKeys() {
  return useQuery({ queryKey: apiKeyKeys.list(), queryFn: async () => [...(await api.get<{ apiKeys: ApiKey[] }>('/api/api-keys')).apiKeys].sort((a, b) => Number(a.createdAt) - Number(b.createdAt)), staleTime: 0 })
}

export const addApiKeyToList = (apiKey: ApiKey) => queryClient.setQueryData<ApiKey[]>(apiKeyKeys.list(), (old) => (old ? [...old, apiKey] : old))
export const updateApiKeyInList = (apiKey: ApiKey) => queryClient.setQueryData<ApiKey[]>(apiKeyKeys.list(), (old) => old?.map((a) => (a.id === apiKey.id ? apiKey : a)))
export const removeApiKeyFromList = (id: string) => queryClient.setQueryData<ApiKey[]>(apiKeyKeys.list(), (old) => old?.filter((a) => a.id !== id))
