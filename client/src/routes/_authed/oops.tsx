import { createFileRoute } from '@tanstack/react-router'
import { searchKeys } from '@/lib/search'
import { Page } from '@/pages/oops'

export const Route = createFileRoute('/_authed/oops')({
  validateSearch: searchKeys('message'),
  component: Page
})
