import { createFileRoute, redirect } from '@tanstack/react-router'
import { Page } from '@/pages/library/$library/narrators'

export const Route = createFileRoute('/_authed/library/$library/narrators')({
  beforeLoad: ({ params, context }) => {
    if (context.libraryData.library.mediaType === 'podcast') throw redirect({ to: '/library/$library', params: { library: params.library } })
  },
  component: Page
})
