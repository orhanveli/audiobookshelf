import { createFileRoute } from '@tanstack/react-router'
import { searchKeys } from '@/lib/search'
import { Page } from '@/pages/audiobook/$id/manage'

export const Route = createFileRoute('/_authed/audiobook/$id/manage')({
  validateSearch: searchKeys('tool'),
  component: Page
})
