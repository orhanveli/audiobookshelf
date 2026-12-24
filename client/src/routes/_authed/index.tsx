import { createFileRoute, redirect } from '@tanstack/react-router'
import { Page } from '@/pages/index'
import { useLibraryStore } from '@/stores/library'

// Legacy `pages/index.vue` asyncData.
export const Route = createFileRoute('/_authed/')({
  beforeLoad: () => {
    const library = useLibraryStore.getState().currentLibraryId
    if (!library) throw redirect({ to: '/oops', search: { message: 'No libraries' } })
    throw redirect({ to: '/library/$library', params: { library } })
  },
  component: Page
})
