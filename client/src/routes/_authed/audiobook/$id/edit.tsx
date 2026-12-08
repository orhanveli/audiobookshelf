import { createFileRoute } from '@tanstack/react-router'
import { Page } from '@/pages/audiobook/$id/edit'

export const Route = createFileRoute('/_authed/audiobook/$id/edit')({
  component: Page
})
