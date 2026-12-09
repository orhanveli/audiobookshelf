import { BookShelfCategorized } from '@/components/app/BookShelfCategorized'
import { BookShelfToolbar } from '@/components/app/BookShelfToolbar'
import { useLibraryStore } from '@/stores/library'
import { usePlayerStore } from '@/stores/player'

/** Legacy `pages/library/_library/index.vue`. */
export function Page() {
  const streamLibraryItem = usePlayerStore((s) => s.streamLibraryItem)
  // Nuxt keyed pages by path: another library is a fresh home
  const libraryId = useLibraryStore((s) => s.currentLibraryId)
  return (
    <div className={`page ${streamLibraryItem ? 'streaming' : ''}`}>
      <BookShelfToolbar isHome />
      <BookShelfCategorized key={libraryId} />
    </div>
  )
}
