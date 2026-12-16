import type { QueryClient } from '@tanstack/react-query'
import { createRootRouteWithContext, Outlet } from '@tanstack/react-router'
import { ErrorScreen } from '@/components/app/ErrorScreen'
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
  ),
  // The only error boundary (router.tsx sets no default): an error in any page replaces the whole layout.
  errorComponent: ({ error }) => (
    <>
      <ErrorScreen statusCode={500} message={error instanceof Error ? error.message : String(error)} />
      <Toaster />
    </>
  )
})
