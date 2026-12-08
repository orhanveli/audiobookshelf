import { createFileRoute } from '@tanstack/react-router'
import { Page } from '@/pages/config/users/$id/sessions'

export const Route = createFileRoute('/_authed/config/users/$id/sessions')({
  component: Page
})
