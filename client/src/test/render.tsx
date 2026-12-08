import { QueryClientProvider, type QueryClient } from '@tanstack/react-query'
import { createMemoryHistory, createRootRoute, createRouter, Outlet, RouterProvider } from '@tanstack/react-router'
import { render, type RenderResult } from '@testing-library/react'
import userEvent, { type UserEvent } from '@testing-library/user-event'
import type { ReactElement } from 'react'
import { queryClient as appQueryClient } from '@/api/query-client'
import { useSession, type SessionState } from '@/stores/session'

export interface RenderOptions {
  session?: Partial<SessionState>
  /** Initial location of the in-memory router the element renders in (default `/`). */
  path?: string
  /** Defaults to the app's singleton (cleared between tests), which module-level cache writers such as `ensureLibrary` use. */
  queryClient?: QueryClient
}

/** Renders `ui` inside the app's shared QueryClient (not isolated per render; pass `queryClient` for that) and an in-memory router whose every path shows `ui`. */
export function renderWithProviders(ui: ReactElement, opts: RenderOptions = {}): RenderResult & { user: UserEvent; queryClient: QueryClient } {
  if (opts.session) useSession.setState(opts.session)
  const queryClient = opts.queryClient ?? appQueryClient
  const rootRoute = createRootRoute({ component: Outlet, notFoundComponent: () => ui })
  const router = createRouter({ routeTree: rootRoute, history: createMemoryHistory({ initialEntries: [opts.path ?? '/'] }) })
  const user = userEvent.setup()
  const result = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  )
  return { ...result, user, queryClient }
}
