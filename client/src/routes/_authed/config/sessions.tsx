import { createFileRoute } from '@tanstack/react-router'
import { Page } from '@/pages/config/sessions'

export const Route = createFileRoute('/_authed/config/sessions')({
  component: Page
})
