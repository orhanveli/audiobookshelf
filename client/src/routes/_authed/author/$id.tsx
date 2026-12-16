import { createFileRoute, redirect } from '@tanstack/react-router'
import { authorQuery } from '@/api/authors'
import { qk } from '@/api/keys'
import { ensureLibrary } from '@/api/libraries'
import type { LibraryWithFilterData } from '@/api/types/library'
import { Page } from '@/pages/author/$id'
import { useLibraryStore } from '@/stores/library'

/** Legacy `pages/author/_id.vue` asyncData: load the author fresh, else go to the authors shelf; load its library when needed. */
export const Route = createFileRoute('/_authed/author/$id')({
  beforeLoad: async ({ params, context: { queryClient } }) => {
    const author = await queryClient.fetchQuery({ ...authorQuery(params.id), staleTime: 0 }).catch((error: unknown) => {
      console.error('Failed to get author', error)
      return null
    })
    const currentLibraryId = useLibraryStore.getState().currentLibraryId
    if (!author) throw redirect({ to: '/library/$library/bookshelf/{-$id}', params: { library: String(currentLibraryId), id: 'authors' } })
    const hasFilterData = !!currentLibraryId && !!queryClient.getQueryData<LibraryWithFilterData>(qk.library(currentLibraryId))?.filterdata
    if (currentLibraryId !== author.libraryId || !hasFilterData) await ensureLibrary(author.libraryId)
  },
  component: Page
})
