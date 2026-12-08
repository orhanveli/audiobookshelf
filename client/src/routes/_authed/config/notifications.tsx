import { createFileRoute } from '@tanstack/react-router'
import { Page } from '@/pages/config/notifications'

export const Route = createFileRoute('/_authed/config/notifications')({
  component: Page
})
