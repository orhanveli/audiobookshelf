import { createFileRoute, redirect } from '@tanstack/react-router'
import { fetchUser } from '@/api/users'
import { Page } from '@/pages/config/users/$id/sessions'

// Legacy `asyncData`: a user that cannot be loaded goes back to the list.
export const Route = createFileRoute('/_authed/config/users/$id/sessions')({
  loader: async ({ params }) => {
    try {
      await fetchUser(params.id)
    } catch (error) {
      console.error('Failed to get user', error)
      throw redirect({ to: '/config/users' })
    }
  },
  component: Page
})
