import { createFileRoute } from '@tanstack/react-router'
import { searchKeys } from '@/lib/search'
import { Page } from '@/pages/login'

// Legacy `layout: 'blank'`: outside the authenticated layout, no socket.
export const Route = createFileRoute('/login')({
  validateSearch: searchKeys('redirect', 'accessToken', 'error', 'autoLaunch'),
  component: Page
})
