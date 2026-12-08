import { createFileRoute } from '@tanstack/react-router'
import { Page } from '@/pages/batch/index'

// DefaultLayout clears `selectedMediaItems` on every route change, after this page first renders: capture the selection in
// `beforeLoad` or `loader` (legacy read it in `asyncData`, before its layout's `$route` watcher ran), not from the store.
export const Route = createFileRoute('/_authed/batch/')({
  component: Page
})
