import { createFileRoute } from '@tanstack/react-router'
import { Page } from '@/pages/config/log'

export const Route = createFileRoute('/_authed/config/log')({
  component: Page
})
