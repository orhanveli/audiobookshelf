import { createFileRoute } from '@tanstack/react-router'
import { Page } from '@/pages/author/$id'

export const Route = createFileRoute('/_authed/author/$id')({
  component: Page
})
