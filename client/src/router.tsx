import type { RouterHistory } from '@tanstack/react-router'
import { createRouter } from '@tanstack/react-router'
import { queryClient } from '@/api/query-client'
import { ErrorScreen } from '@/components/app/ErrorScreen'
import { routerBasePath } from '@/config'
import { routeTree } from './routeTree.gen'

/** Vue Router 3 `encode` (legacy query strings): `encodeURIComponent` plus `!'()*`, with `,` left readable. */
const encode = (s: string) =>
  encodeURIComponent(s)
    .replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16))
    .replace(/%2C/g, ',')

/** Query values stay strings like legacy `$route.query` (the router default JSON-parses `1`, `true`, `[…]`). */
export function parseSearch(searchStr: string): Record<string, string> {
  const search: Record<string, string> = {}
  for (const [key, value] of new URLSearchParams(searchStr)) if (!(key in search)) search[key] = value
  return search
}

export function stringifySearch(search: Record<string, unknown>): string {
  const parts = Object.entries(search)
    .filter(([, value]) => value !== undefined && value !== null)
    .map(([key, value]) => `${encode(key)}=${encode(String(value))}`)
  return parts.length ? `?${parts.join('&')}` : ''
}

export function createAppRouter(basepath: string, history?: RouterHistory) {
  return createRouter({
    routeTree,
    basepath: basepath || '/',
    history,
    context: { queryClient },
    parseSearch,
    stringifySearch,
    // Legacy `layouts/error.vue` (Nuxt's 404 page). Uncaught page errors: the root route's `errorComponent` only, so they
    // bubble past `_authed` and replace the whole layout, as Nuxt's error layout did.
    defaultNotFoundComponent: () => <ErrorScreen statusCode={404} message="This page could not be found" />
  })
}

export type AppRouter = ReturnType<typeof createAppRouter>

export const router: AppRouter = createAppRouter(routerBasePath)

declare module '@tanstack/react-router' {
  interface Register {
    router: AppRouter
  }
}
