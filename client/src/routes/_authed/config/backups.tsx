import { createFileRoute, redirect } from '@tanstack/react-router'
import { isAdminOrUp } from '@/lib/permissions'
import { session } from '@/stores/session'
import { searchKeys } from '@/lib/search'
import { Page } from '@/pages/config/backups'

export const Route = createFileRoute('/_authed/config/backups')({
  // Legacy `asyncData`: admin only.
  beforeLoad: () => {
    if (!isAdminOrUp(session.getState().user)) throw redirect({ to: '/' })
  },
  validateSearch: searchKeys('backup'),
  component: Page
})
