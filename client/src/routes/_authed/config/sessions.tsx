import { createFileRoute, redirect } from '@tanstack/react-router'
import { isAdminOrUp } from '@/lib/permissions'
import { session } from '@/stores/session'
import { Page } from '@/pages/config/sessions'

export const Route = createFileRoute('/_authed/config/sessions')({
  // Legacy `asyncData`: admin only.
  beforeLoad: () => {
    if (!isAdminOrUp(session.getState().user)) throw redirect({ to: '/' })
  },
  component: Page
})
