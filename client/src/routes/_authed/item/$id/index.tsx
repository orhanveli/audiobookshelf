import { createFileRoute, redirect } from '@tanstack/react-router'
import { itemPageQuery } from '@/api/item-page'
import { qk } from '@/api/keys'
import { ensureLibrary } from '@/api/libraries'
import type { LibraryWithFilterData } from '@/api/types/library'
import { Page } from '@/pages/item/$id/index'
import { useLibraryStore } from '@/stores/library'

/** Legacy `pages/item/_id/index.vue` asyncData: load the item (fresh on every visit), go home when it fails, load its library when it is not the current one. */
export const Route = createFileRoute('/_authed/item/$id/')({
  beforeLoad: async ({ params, context: { queryClient } }) => {
    const item = await queryClient.fetchQuery({ ...itemPageQuery(params.id), staleTime: 0 }).catch((error: unknown) => {
      console.error('Failed', error)
      return null
    })
    if (!item) {
      console.error('No item...', params.id)
      throw redirect({ to: '/' })
    }
    const currentLibraryId = useLibraryStore.getState().currentLibraryId
    const hasFilterData = !!currentLibraryId && !!queryClient.getQueryData<LibraryWithFilterData>(qk.library(currentLibraryId))?.filterdata
    if (currentLibraryId !== item.libraryId || !hasFilterData) await ensureLibrary(item.libraryId)
  },
  component: Page
})
