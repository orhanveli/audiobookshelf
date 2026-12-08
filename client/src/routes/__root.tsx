import type { QueryClient } from '@tanstack/react-query'
import { createRootRouteWithContext, Outlet } from '@tanstack/react-router'

export interface RouterContext {
  queryClient: QueryClient
}

// Minimal outlet; Task 3 fills the root route.
export const Route = createRootRouteWithContext<RouterContext>()({
  component: Outlet
})
