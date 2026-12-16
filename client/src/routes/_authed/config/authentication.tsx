import { createFileRoute, redirect } from '@tanstack/react-router'
import { fetchAuthSettings } from '@/api/auth-settings'
import { isAdminOrUp } from '@/lib/permissions'
import { session } from '@/stores/session'
import { Page } from '@/pages/config/authentication'

export const Route = createFileRoute('/_authed/config/authentication')({
  // Legacy `asyncData`: admin only.
  beforeLoad: () => {
    if (!isAdminOrUp(session.getState().user)) throw redirect({ to: '/' })
  },
  // Legacy `asyncData`: settings that cannot be loaded send the user back to `/config`.
  loader: async () => {
    try {
      await fetchAuthSettings()
    } catch (error) {
      console.error('Failed', error)
      throw redirect({ to: '/config' })
    }
  },
  component: Page
})
