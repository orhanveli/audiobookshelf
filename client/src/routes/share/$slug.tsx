import { createFileRoute } from '@tanstack/react-router'
import { searchKeys } from '@/lib/search'
import { Page } from '@/pages/share/$slug'

// Legacy `layout: 'blank'`: outside the authenticated layout, no socket.
export const Route = createFileRoute('/share/$slug')({
  validateSearch: searchKeys('t'),
  component: Page
})
