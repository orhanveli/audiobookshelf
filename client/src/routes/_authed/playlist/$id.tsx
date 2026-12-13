import { createFileRoute, redirect } from '@tanstack/react-router'
import { ensureLibrary } from '@/api/libraries'
import { playlistQuery } from '@/api/playlists'
import { Page } from '@/pages/playlist/$id'
import { useLibraryStore } from '@/stores/library'

/** Legacy `pages/playlist/_id.vue` asyncData: load the playlist fresh, go home when it fails, switch to its library. */
export const Route = createFileRoute('/_authed/playlist/$id')({
  beforeLoad: async ({ params, context: { queryClient } }) => {
    const playlist = await queryClient.fetchQuery({ ...playlistQuery(params.id), staleTime: 0 }).catch((error: unknown) => {
      console.error('Failed', error)
      return null
    })
    if (!playlist) throw redirect({ to: '/' })
    if (playlist.libraryId !== useLibraryStore.getState().currentLibraryId) await ensureLibrary(playlist.libraryId)
  },
  component: Page
})
