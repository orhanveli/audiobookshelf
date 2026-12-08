import { createFileRoute } from '@tanstack/react-router'
import { Page } from '@/pages/config/users/$id/index'

export const Route = createFileRoute('/_authed/config/users/$id/')({
  component: Page
})
