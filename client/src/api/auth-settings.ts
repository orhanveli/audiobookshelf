import { useQuery } from '@tanstack/react-query'
import { api } from '@/lib/http'
import { queryClient } from './query-client'
import type { ServerSettings } from './types/server-settings'
import type { AuthSettings, OpenIdConfig } from './types/config-b'

export const authSettingsKeys = { all: () => ['authSettings'] as const }
const queryFn = () => api.get<AuthSettings>('/api/auth-settings')

/** `GET /api/auth-settings`, fresh on each visit (legacy `asyncData`); the route loader fetches it first. */
export const fetchAuthSettings = () => queryClient.fetchQuery({ queryKey: authSettingsKeys.all(), queryFn, staleTime: 0 })
export const useAuthSettings = () => useQuery({ queryKey: authSettingsKeys.all(), queryFn })

export const updateAuthSettings = (body: AuthSettings) => api.patch<{ updated?: boolean; serverSettings: ServerSettings }>('/api/auth-settings', body)

/** `GET /auth/openid/config?issuer=<url>`: the server fetches the issuer's discovery document. */
export const fetchOpenIdConfig = (issuer: string) => api.get<OpenIdConfig>('/auth/openid/config', { query: { issuer } })
