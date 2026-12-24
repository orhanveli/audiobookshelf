import { createFileRoute, redirect } from '@tanstack/react-router'
import { isAdminOrUp } from '@/lib/permissions'
import { Page } from '@/pages/config'
import { session } from '@/stores/session'

// Legacy `pages/config.vue` asyncData: users below admin only see their listening stats.
export const Route = createFileRoute('/_authed/config')({
  beforeLoad: ({ location }) => {
    if (!isAdminOrUp(session.getState().user) && location.pathname.replace(/\/+$/, '') !== '/config/stats') throw redirect({ to: '/config/stats' })
  },
  component: Page
})
