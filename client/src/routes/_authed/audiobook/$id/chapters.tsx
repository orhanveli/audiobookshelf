import { createFileRoute } from '@tanstack/react-router'
import { Page } from '@/pages/audiobook/$id/chapters'

export const Route = createFileRoute('/_authed/audiobook/$id/chapters')({
  component: Page
})
