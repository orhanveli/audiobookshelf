import { createFileRoute } from '@tanstack/react-router'
import { Page } from '@/pages/upload/index'

export const Route = createFileRoute('/_authed/upload/')({
  component: Page
})
