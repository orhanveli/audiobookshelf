import { createFileRoute } from '@tanstack/react-router'
import { Page } from '@/pages/library/$library/series/$id'

export const Route = createFileRoute('/_authed/library/$library/series/{-$id}')({
  component: Page
})
