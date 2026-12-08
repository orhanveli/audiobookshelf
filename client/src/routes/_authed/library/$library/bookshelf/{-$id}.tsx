import { createFileRoute } from '@tanstack/react-router'
import { searchKeys } from '@/lib/search'
import { Page } from '@/pages/library/$library/bookshelf/$id'

export const Route = createFileRoute('/_authed/library/$library/bookshelf/{-$id}')({
  validateSearch: searchKeys('filter', 'sort', 'desc'),
  component: Page
})
