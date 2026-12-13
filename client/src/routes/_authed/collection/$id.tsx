import { createFileRoute, redirect } from '@tanstack/react-router'
import { collectionQuery } from '@/api/collections'
import { ensureLibrary } from '@/api/libraries'
import { Page } from '@/pages/collection/$id'
import { useLibraryStore } from '@/stores/library'

/** Legacy `pages/collection/_id.vue` asyncData: load the collection fresh, go home when it fails, switch to its library. */
export const Route = createFileRoute('/_authed/collection/$id')({
  beforeLoad: async ({ params, context: { queryClient } }) => {
    const collection = await queryClient.fetchQuery({ ...collectionQuery(params.id), staleTime: 0 }).catch((error: unknown) => {
      console.error('Failed', error)
      return null
    })
    if (!collection) throw redirect({ to: '/' })
    if (collection.libraryId !== useLibraryStore.getState().currentLibraryId) await ensureLibrary(collection.libraryId)
  },
  component: Page
})
