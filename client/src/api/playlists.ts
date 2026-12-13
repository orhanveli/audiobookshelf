import { queryOptions } from '@tanstack/react-query'
import { api } from '@/lib/http'
import { qk } from './keys'
import type { ExpandedPlaylist } from './types/collections'
import type { Playlist } from './types/misc'

/** Task 8 keys under the `playlists` root. */
export const playlistKeys = {
  playlist: (id: string) => ['playlists', id] as const
}

/** The playlist page's entry; fetched fresh by the route on every visit, kept current from socket `playlist_updated`. */
export function playlistQuery(id: string) {
  return queryOptions({ queryKey: playlistKeys.playlist(id), queryFn: () => api.get<ExpandedPlaylist>(`/api/playlists/${id}`), staleTime: Infinity })
}

/** `GET /api/libraries/:id/playlists`: the user's playlists in the library. */
export function libraryPlaylistsQuery(libraryId: string) {
  return queryOptions({
    queryKey: qk.libraryPlaylists(libraryId),
    queryFn: async () => (await api.get<{ results?: Playlist[] }>(`/api/libraries/${libraryId}/playlists`)).results ?? [],
    staleTime: Infinity
  })
}
