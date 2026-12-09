import { createFileRoute, redirect } from '@tanstack/react-router'
import { ensureItemLibrary, loadToolsItem } from '@/api/audiobook-tools'
import { isAdminOrUp } from '@/lib/permissions'
import { searchKeys } from '@/lib/search'
import { session } from '@/stores/session'
import { Page } from '@/pages/audiobook/$id/manage'

// Legacy `redirect('/?error=…')`: `/` itself redirects to the library and drops the query, so no toast follows.
const home = (error?: string) => redirect({ to: '/', search: (error ? { error } : {}) as never })

export const Route = createFileRoute('/_authed/audiobook/$id/manage')({
  validateSearch: searchKeys('tool'),
  // Legacy `asyncData` (the user check is `_authed`'s). Not on a `?tool=` change: legacy only replaced the URL.
  // Typed by hand: an inferred `beforeLoad` drops this route's search type from the route tree (tsc cycle).
  beforeLoad: async ({ params, cause }: { params: { id: string }; cause: string }): Promise<void> => {
    if (cause === 'stay') return
    if (!isAdminOrUp(session.getState().user)) throw home('unauthorized')
    const libraryItem = await loadToolsItem(params.id)
    if (!libraryItem) throw home('not found')
    if (libraryItem.mediaType !== 'book') throw home('invalid media type')
    if (!libraryItem.media.audioFiles?.length) throw home('no audio files')
    await ensureItemLibrary(libraryItem)
  },
  component: Page
})
