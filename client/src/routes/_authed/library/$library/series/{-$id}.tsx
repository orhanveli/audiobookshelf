import { createFileRoute, redirect } from '@tanstack/react-router'
import { fetchSeries } from '@/api/bookshelf'
import { Page } from '@/pages/library/$library/series/$id'

export const Route = createFileRoute('/_authed/library/$library/series/{-$id}')({
  beforeLoad: async ({ params, context }) => {
    const library = context.libraryData.library
    if (library.mediaType === 'podcast') throw redirect({ to: '/library/$library', params: { library: params.library } })
    const series = await fetchSeries(library.id, params.id ?? '')
    if (!series) throw redirect({ to: '/oops', search: { message: 'Series not found' } })
  },
  component: Page
})
