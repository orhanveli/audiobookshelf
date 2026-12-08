import { useMatches } from '@tanstack/react-router'

/**
 * The Nuxt route name legacy compared against (`library-library-bookshelf-id`, `config-users-id`, `config`) from a
 * route id (`/_authed/library/$library/bookshelf/{-$id}`); `''` for the root.
 */
export function nuxtRouteName(routeId: string): string {
  if (routeId === '/_authed/') return 'index'
  return routeId
    .replace(/^\/_authed/, '')
    .replace(/\{-\$(\w+)\}/g, '$1')
    .replace(/\$(\w+)/g, '$1')
    .replace(/^\/|\/$/g, '')
    .replace(/\//g, '-')
}

/** Legacy `$route.name` of the current page (`''` while no page matches, like legacy's missing name). */
export function useRouteName(): string {
  return useMatches({ select: (matches) => nuxtRouteName(matches.at(-1)?.routeId ?? '') })
}
