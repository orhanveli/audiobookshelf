import { createFileRoute, redirect } from '@tanstack/react-router'
import { isAdminOrUp } from '@/lib/permissions'
import { Page } from '@/pages/library/$library/stats'
import { session } from '@/stores/session'

export const Route = createFileRoute('/_authed/library/$library/stats')({
  beforeLoad: () => {
    if (!isAdminOrUp(session.getState().user)) throw redirect({ to: '/' })
  },
  component: Page
})
