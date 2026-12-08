import { createFileRoute } from '@tanstack/react-router'
import { Page } from '@/pages/config/libraries'

export const Route = createFileRoute('/_authed/config/libraries')({
  component: Page
})
