import { createFileRoute } from '@tanstack/react-router'
import { Page } from '@/pages/library/$library/podcast/download-queue'

export const Route = createFileRoute('/_authed/library/$library/podcast/download-queue')({
  component: Page
})
