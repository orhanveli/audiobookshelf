import { createFileRoute } from '@tanstack/react-router'
import { Page } from '@/pages/collection/$id'

export const Route = createFileRoute('/_authed/collection/$id')({
  component: Page
})
