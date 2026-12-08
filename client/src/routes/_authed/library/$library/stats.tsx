import { createFileRoute } from '@tanstack/react-router'
import { Page } from '@/pages/library/$library/stats'

export const Route = createFileRoute('/_authed/library/$library/stats')({
  component: Page
})
