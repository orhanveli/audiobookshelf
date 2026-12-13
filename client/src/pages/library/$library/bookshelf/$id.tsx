import { useParams } from '@tanstack/react-router'
import { BookShelfToolbar } from '@/components/app/BookShelfToolbar'
import { LazyBookshelf } from '@/components/app/LazyBookshelf'
import { usePlayerStore } from '@/stores/player'

/** Legacy `pages/library/_library/bookshelf/_id.vue`; the route applies the query to the settings. */
export function Page() {
  const streamLibraryItem = usePlayerStore((s) => s.streamLibraryItem)
  const params = useParams({ strict: false, select: (p: { library?: string; id?: string }) => ({ library: p.library ?? '', id: p.id || '' }) })
  // Nuxt keyed pages by path: each tab (and library) mounts a fresh bookshelf
  const key = `${params.library}/${params.id}`
  return (
    <div className={`page ${streamLibraryItem ? 'streaming' : ''}`}>
      <BookShelfToolbar key={key} page={params.id} />
      <LazyBookshelf key={key} page={params.id} />
    </div>
  )
}
