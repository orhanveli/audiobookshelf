import { createFileRoute } from '@tanstack/react-router'
import { Page } from '@/pages/library/$library/index'

export const Route = createFileRoute('/_authed/library/$library/')({
  component: Page
})
