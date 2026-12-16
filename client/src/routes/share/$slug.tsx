import { createFileRoute } from '@tanstack/react-router'
import { fetchPublicShare } from '@/api/share'
import { searchKeys } from '@/lib/search'
import { Page } from '@/pages/share/$slug'

// Legacy `layout: 'blank'`: outside the authenticated layout, no socket.
export const Route = createFileRoute('/share/$slug')({
  validateSearch: searchKeys('t'),
  // Legacy `asyncData`: the share loads before the page renders; a failed load shows the 404 screen.
  loader: async ({ params, location }) => ({ mediaItemShare: await fetchPublicShare(params.slug, (location.search as { t?: string }).t) }),
  component: Page
})
