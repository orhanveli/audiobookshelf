import { createRouter } from '@tanstack/react-router'
import { queryClient } from '@/api/query-client'
import { routerBasePath } from '@/config'
import { routeTree } from './routeTree.gen'

export function createAppRouter(basepath: string) {
  return createRouter({ routeTree, basepath: basepath || '/', context: { queryClient } })
}

export type AppRouter = ReturnType<typeof createAppRouter>

export const router: AppRouter = createAppRouter(routerBasePath)

declare module '@tanstack/react-router' {
  interface Register {
    router: AppRouter
  }
}
