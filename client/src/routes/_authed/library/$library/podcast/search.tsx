import { createFileRoute } from '@tanstack/react-router'
import { Page } from '@/pages/library/$library/podcast/search'

export const Route = createFileRoute('/_authed/library/$library/podcast/search')({
  component: Page
})
