import { createFileRoute } from '@tanstack/react-router'
import { Page } from '@/pages/config/item-metadata-utils/custom-metadata-providers'

export const Route = createFileRoute('/_authed/config/item-metadata-utils/custom-metadata-providers')({
  component: Page
})
