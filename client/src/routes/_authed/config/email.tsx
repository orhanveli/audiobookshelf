import { createFileRoute } from '@tanstack/react-router'
import { Page } from '@/pages/config/email'

export const Route = createFileRoute('/_authed/config/email')({
  component: Page
})
