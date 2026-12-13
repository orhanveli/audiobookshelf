import { createFileRoute, redirect } from '@tanstack/react-router'
import { Page } from '@/pages/library/$library/podcast/download-queue'

export const Route = createFileRoute('/_authed/library/$library/podcast/download-queue')({
  // Legacy `asyncData`: book libraries go to the library home.
  beforeLoad: ({ context, params }) => {
    if (context.libraryData.library.mediaType === 'book') throw redirect({ to: '/library/$library', params: { library: params.library } })
  },
  component: Page
})
