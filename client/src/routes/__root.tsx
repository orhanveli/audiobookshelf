import type { QueryClient } from '@tanstack/react-query'
import { createRootRouteWithContext, Outlet } from '@tanstack/react-router'
import { Toaster } from '@/components/ui/shadcn/sonner'

export interface RouterContext {
  queryClient: QueryClient
}

// Toasts show on every page (the login page uses them too); the layouts are the `_authed` route and the blank pages.
export const Route = createRootRouteWithContext<RouterContext>()({
  component: () => (
    <>
      <Outlet />
      <Toaster />
    </>
  )
})
