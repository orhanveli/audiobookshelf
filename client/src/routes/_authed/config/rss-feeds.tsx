import { createFileRoute } from '@tanstack/react-router'
import { Page } from '@/pages/config/rss-feeds'

export const Route = createFileRoute('/_authed/config/rss-feeds')({
  component: Page
})
