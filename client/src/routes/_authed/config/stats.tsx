import { createFileRoute } from '@tanstack/react-router'
import { Page } from '@/pages/config/stats'

export const Route = createFileRoute('/_authed/config/stats')({
  component: Page
})
