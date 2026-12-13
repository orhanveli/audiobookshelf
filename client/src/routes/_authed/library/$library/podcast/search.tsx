import { createFileRoute, redirect } from '@tanstack/react-router'
import { isAdminOrUp } from '@/lib/permissions'
import { session } from '@/stores/session'
import { Page } from '@/pages/library/$library/podcast/search'

export const Route = createFileRoute('/_authed/library/$library/podcast/search')({
  // Legacy `asyncData`: admins only, and book libraries go to the library home.
  beforeLoad: ({ context, params }) => {
    if (!isAdminOrUp(session.getState().user)) throw redirect({ to: '/library/$library', params: { library: params.library } })
    if (context.libraryData.library.mediaType === 'book') throw redirect({ to: '/library/$library', params: { library: params.library } })
  },
  component: Page
})
