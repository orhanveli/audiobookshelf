import { createFileRoute } from '@tanstack/react-router'
import { searchKeys } from '@/lib/search'
import { Page } from '@/pages/config/backups'

export const Route = createFileRoute('/_authed/config/backups')({
  validateSearch: searchKeys('backup'),
  component: Page
})
