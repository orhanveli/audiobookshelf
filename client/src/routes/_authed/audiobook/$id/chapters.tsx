import { createFileRoute, redirect } from '@tanstack/react-router'
import { ensureItemLibrary, loadToolsItem } from '@/api/audiobook-tools'
import { userCan } from '@/lib/permissions'
import { session } from '@/stores/session'
import { Page } from '@/pages/audiobook/$id/chapters'

// Legacy `redirect('/?error=…')`: `/` itself redirects to the library and drops the query, so no toast follows.
const home = (error?: string) => redirect({ to: '/', search: (error ? { error } : {}) as never })

export const Route = createFileRoute('/_authed/audiobook/$id/chapters')({
  // Legacy `asyncData`.
  beforeLoad: async ({ params }) => {
    if (!userCan(session.getState().user, 'update')) throw home('unauthorized')
    const libraryItem = await loadToolsItem(params.id)
    if (!libraryItem) throw home()
    if (libraryItem.mediaType !== 'book') throw home()
    await ensureItemLibrary(libraryItem)
  },
  component: Page
})
