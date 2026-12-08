import { createFileRoute } from '@tanstack/react-router'
import { Page } from '@/pages/batch/index'

export const Route = createFileRoute('/_authed/batch/')({
  component: Page
})
