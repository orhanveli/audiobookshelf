import { createFileRoute } from '@tanstack/react-router'
import { Page } from '@/pages/config/authentication'

export const Route = createFileRoute('/_authed/config/authentication')({
  component: Page
})
