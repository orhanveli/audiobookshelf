import { createFileRoute } from '@tanstack/react-router'
import { Page } from '@/pages/library/$library/podcast/latest'

export const Route = createFileRoute('/_authed/library/$library/podcast/latest')({
  component: Page
})
