import { createFileRoute, redirect } from '@tanstack/react-router'
import { DefaultLayout } from '@/components/app/DefaultLayout'
import { session } from '@/stores/session'

/**
 * Legacy `middleware/authenticated.js` + `layouts/default.vue`. Without a user (also after every hard reload: the
 * user comes from `/login`'s `/api/authorize`) go to `/login`, with the page as `redirect` except for `/` and `/batch`.
 */
export const Route = createFileRoute('/_authed')({
  beforeLoad: ({ location }) => {
    if (session.getState().user) return
    const path = location.pathname.replace(/\/+$/, '') || '/'
    if (path === '/' || path === '/batch') throw redirect({ to: '/login' })
    throw redirect({ to: '/login', search: { redirect: location.href } })
  },
  component: DefaultLayout
})
