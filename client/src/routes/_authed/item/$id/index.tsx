import { createFileRoute } from '@tanstack/react-router'
import { Page } from '@/pages/item/$id/index'

export const Route = createFileRoute('/_authed/item/$id/')({
  component: Page
})
