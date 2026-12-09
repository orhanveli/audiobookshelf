import { createFileRoute } from '@tanstack/react-router'
import { Page } from '@/pages/config/item-metadata-utils/genres'

export const Route = createFileRoute('/_authed/config/item-metadata-utils/genres')({
  component: Page
})
