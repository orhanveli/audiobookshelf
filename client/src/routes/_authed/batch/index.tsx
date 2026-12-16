import { createFileRoute, redirect } from '@tanstack/react-router'
import type { LibraryItem } from '@/api/types/library-item'
import { ApiError, api } from '@/lib/http'
import { Page } from '@/pages/batch/index'
import { useUiStore } from '@/stores/ui'

// DefaultLayout clears `selectedMediaItems` on every route change, after this page first renders: capture the selection in
// `beforeLoad` or `loader` (legacy read it in `asyncData`, before its layout's `$route` watcher ran), not from the store.
export const Route = createFileRoute('/_authed/batch/')({
  beforeLoad: () => {
    const selected = useUiStore.getState().selectedMediaItems
    if (!selected.length) throw redirect({ to: '/' })
    return { libraryItemIds: selected.map((i) => i.id) }
  },
  loader: async ({ context: { libraryItemIds } }) => {
    const libraryItems = await api
      .post<{ libraryItems: LibraryItem[] }>('/api/items/batch/get', { libraryItemIds })
      .then((res) => res.libraryItems)
      .catch((error: unknown) => {
        const errorMsg = (error instanceof ApiError && error.data) || 'Failed to get items'
        console.error(errorMsg, error)
        return [] as LibraryItem[]
      })
    // Legacy reads `libraryItems[0].mediaType` unguarded: a failed load ends on the error page (PORTING.md Task 14).
    if (!libraryItems.length) throw new TypeError("Cannot read properties of undefined (reading 'mediaType')")
    return { mediaType: libraryItems[0].mediaType, libraryItems }
  },
  // Legacy `asyncData` blocked on a fresh `batch/get` every visit: no cached match to show (and later wipe) on re-entry.
  gcTime: 0,
  component: Page
})
