import { createFileRoute } from '@tanstack/react-router'
import { Page } from '@/pages/config/item-metadata-utils/tags'

export const Route = createFileRoute('/_authed/config/item-metadata-utils/tags')({
  component: Page
})
