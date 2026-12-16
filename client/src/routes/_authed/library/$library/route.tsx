import { createFileRoute, redirect } from '@tanstack/react-router'
import { ensureLibrary } from '@/api/libraries'
import type { LibraryWithFilterData } from '@/api/types/library'

let last: { pathname: string; libraryData: LibraryWithFilterData } | null = null

/**
 * Every `/library/$library/*` page: legacy `libraries/fetch` in each page's asyncData, done once here. Child routes
 * read `libraryData` from the route context for their own redirects (media type, admin).
 */
export const Route = createFileRoute('/_authed/library/$library')({
  beforeLoad: async ({ params, location, cause }) => {
    // A query-only change keeps the page (Nuxt did not re-run asyncData without `watchQuery`).
    if (cause === 'stay' && last?.pathname === location.pathname && last.libraryData.library.id === params.library) return { libraryData: last.libraryData }
    const libraryData = await ensureLibrary(params.library)
    if (!libraryData) {
      // The library home and stats pages quoted the id; the others did not.
      const quoted = /^\/library\/[^/]+(\/stats)?\/?$/.test(location.pathname)
      throw redirect({ to: '/oops', search: { message: quoted ? `Library "${params.library}" not found` : 'Library not found' } })
    }
    last = { pathname: location.pathname, libraryData }
    return { libraryData }
  }
})
