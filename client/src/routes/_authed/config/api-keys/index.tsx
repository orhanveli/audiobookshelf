import { createFileRoute } from '@tanstack/react-router'
import { Page } from '@/pages/config/api-keys/index'

export const Route = createFileRoute('/_authed/config/api-keys/')({
  component: Page
})
