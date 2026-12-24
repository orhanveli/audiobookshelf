import { createFileRoute } from '@tanstack/react-router'
import { searchKeys } from '@/lib/search'
import { Page } from '@/pages/library/$library/search'

export const Route = createFileRoute('/_authed/library/$library/search')({
  validateSearch: searchKeys('q'),
  component: Page
})
