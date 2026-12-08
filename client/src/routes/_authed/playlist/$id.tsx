import { createFileRoute } from '@tanstack/react-router'
import { Page } from '@/pages/playlist/$id'

export const Route = createFileRoute('/_authed/playlist/$id')({
  component: Page
})
