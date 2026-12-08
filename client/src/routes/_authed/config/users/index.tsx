import { createFileRoute } from '@tanstack/react-router'
import { Page } from '@/pages/config/users/index'

export const Route = createFileRoute('/_authed/config/users/')({
  component: Page
})
