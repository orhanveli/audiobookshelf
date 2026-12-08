import { createFileRoute } from '@tanstack/react-router'
import { Page } from '@/pages/library/$library/narrators'

export const Route = createFileRoute('/_authed/library/$library/narrators')({
  component: Page
})
