import { createFileRoute } from '@tanstack/react-router'
import { Page } from '@/pages/config/index'

export const Route = createFileRoute('/_authed/config/')({
  component: Page
})
