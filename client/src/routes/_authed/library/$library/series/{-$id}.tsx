import { createFileRoute, redirect } from '@tanstack/react-router'
import { fetchSeries } from '@/api/bookshelf'
import { Page } from '@/pages/library/$library/series/$id'

export const Route = createFileRoute('/_authed/library/$library/series/{-$id}')({
  // Not on a query-only change (LazyBookshelf's replaceState): Nuxt ran asyncData once per visit
  beforeLoad: async ({ params, context, cause }) => {
    if (cause === 'stay') return
    const library = context.libraryData.library
    if (library.mediaType === 'podcast') throw redirect({ to: '/library/$library', params: { library: params.library } })
    const series = await fetchSeries(library.id, params.id ?? '')
    if (!series) throw redirect({ to: '/oops', search: { message: 'Series not found' } })
  },
  component: Page
})
