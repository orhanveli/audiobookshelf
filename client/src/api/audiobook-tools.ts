import { useQuery } from '@tanstack/react-query'
import { api } from '@/lib/http'
import { randomId } from '@/lib/random-id'
import { useLibraryStore } from '@/stores/library'
import { qk } from './keys'
import { ensureLibrary } from './libraries'
import { queryClient } from './query-client'
import type { LibraryItem } from './types/library-item'
import type { MetadataObject } from './types/audiobook-tools'
import type { PlayRequest, PlaySession } from './types/player'

const expanded = { expanded: 1 }

/** The item as the tools pages load it (`?expanded=1`); shares the `['items', id]` prefix so socket `item_updated` reaches it. */
const itemKey = (id: string) => qk.item(id, expanded)

export const audiobookToolsKeys = {
  metadataObject: (id: string) => ['audiobookTools', id, 'metadataObject'] as const
}

/** Legacy `asyncData`: `GET /api/items/:id?expanded=1`, fresh on every visit; `null` when it fails. */
export async function loadToolsItem(id: string): Promise<LibraryItem | null> {
  try {
    return await queryClient.fetchQuery({ queryKey: itemKey(id), queryFn: () => api.get<LibraryItem>(`/api/items/${id}`, { query: expanded }), staleTime: 0 })
  } catch (error) {
    console.error('Failed', error)
    return null
  }
}

/** Legacy asyncData: `libraries/fetch` when the item is in another library or the library's filter data is not loaded. */
export async function ensureItemLibrary(item: LibraryItem): Promise<void> {
  if (useLibraryStore.getState().currentLibraryId !== item.libraryId || !queryClient.getQueryData(qk.library(item.libraryId))) await ensureLibrary(item.libraryId)
}

/** The item `loadToolsItem` cached; socket `item_updated` replaces it, `refetch` is legacy `reloadLibraryItem`. */
export function useToolsItem<T extends LibraryItem>(id: string) {
  return useQuery({ queryKey: itemKey(id), queryFn: () => api.get<T>(`/api/items/${id}`, { query: expanded }), staleTime: Infinity })
}

/** Legacy manage.vue `fetchMetadataEmbedObject`. */
export function useMetadataObject(id: string) {
  return useQuery({ queryKey: audiobookToolsKeys.metadataObject(id), queryFn: () => api.get<MetadataObject>(`/api/items/${id}/metadata-object`), staleTime: Infinity })
}

/** The chapter preview's own device (P4-R27): the server closes a user's open sessions per device, so this keeps the main player's session open. */
function getPreviewDeviceId(): string {
  let deviceId = localStorage.getItem('absPreviewDeviceId')
  if (!deviceId) {
    deviceId = randomId()
    localStorage.setItem('absPreviewDeviceId', deviceId)
  }
  return deviceId
}

/** P4-R27: a direct-play session whose `/public/session/:sid/track/:index` URLs feed the chapter preview (legacy used `contentUrl?token=`). It is never synced. */
export function startPreviewSession(id: string): Promise<PlaySession | null> {
  const payload: PlayRequest = {
    deviceInfo: { clientName: 'Abs Web', deviceId: getPreviewDeviceId() },
    supportedMimeTypes: [], // unused by the server when forceDirectPlay is set
    mediaPlayer: 'html5',
    forceTranscode: false,
    forceDirectPlay: true
  }
  return api.post<PlaySession>(`/api/items/${id}/play`, payload).catch((error: unknown) => {
    console.error('Failed to start chapter preview', error)
    return null
  })
}

/** Closed without a body: the server saves no session, progress or stats when nothing was synced. */
export function closePreviewSession(sessionId: string): Promise<unknown> {
  return api.post(`/api/session/${sessionId}/close`).catch((error: unknown) => console.error('Failed to close chapter preview session', error))
}
