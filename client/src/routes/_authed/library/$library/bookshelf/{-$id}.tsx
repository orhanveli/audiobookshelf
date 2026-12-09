import { createFileRoute, redirect } from '@tanstack/react-router'
import type { LibraryWithFilterData } from '@/api/types/library'
import { searchKeys } from '@/lib/search'
import { Page } from '@/pages/library/$library/bookshelf/$id'
import { updateUserSettings } from '@/stores/user-settings'

type Query = { filter?: string; sort?: string; desc?: string }

/** Legacy `asyncData`: the query sets the sort and filter settings; podcast libraries have no collections, series or authors tab. */
function enterBookshelf(params: { library: string; id?: string }, search: Query, libraryData: LibraryWithFilterData): void {
  if (search.filter || search.sort || search.desc) {
    const isSeries = params.id === 'series'
    updateUserSettings({
      [isSeries ? 'seriesFilterBy' : 'filterBy']: search.filter || undefined,
      [isSeries ? 'seriesSortBy' : 'orderBy']: search.sort || undefined,
      [isSeries ? 'seriesSortDesc' : 'orderDesc']: search.desc == '0' ? false : search.desc == '1' ? true : undefined
    })
  }
  if (libraryData.library.mediaType === 'podcast' && (params.id === 'collections' || params.id === 'series' || params.id === 'authors')) throw redirect({ to: '/library/$library', params: { library: params.library } })
}

export const Route = createFileRoute('/_authed/library/$library/bookshelf/{-$id}')({
  validateSearch: searchKeys('filter', 'sort', 'desc'),
  // Not on a query-only change: Nuxt did not re-run asyncData then (the bookshelf watches the filter itself)
  // Typed by hand: an inferred `beforeLoad` here drops this route's search type from the route tree (tsc cycle)
  beforeLoad: (opts: { params: { library: string; id?: string }; search: Query; context: { libraryData: LibraryWithFilterData }; cause: string }): void => {
    if (opts.cause !== 'stay') enterBookshelf(opts.params, opts.search, opts.context.libraryData)
  },
  component: Page
})
