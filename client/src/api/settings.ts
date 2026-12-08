import { api, ApiError } from '@/lib/http'
import { session } from '@/stores/session'
import type { ServerSettings } from './types/server-settings'

/** Legacy root `updateServerSettings`: `PATCH /api/settings`, stores the new settings, returns `{ error }` instead of throwing. */
export async function updateServerSettings(patch: Partial<ServerSettings>): Promise<{ error?: string; success?: boolean; serverSettings?: ServerSettings }> {
  try {
    const result = await api.patch<{ success?: boolean; serverSettings?: ServerSettings } | null>('/api/settings', { ...patch })
    if (result?.serverSettings) session.getState().setServerSettings(result.serverSettings)
    return result ?? {}
  } catch (error) {
    console.error('Failed to update server settings', error)
    const data = error instanceof ApiError ? error.data : null
    return { error: typeof data === 'string' && data ? data : 'Unknown error' }
  }
}
