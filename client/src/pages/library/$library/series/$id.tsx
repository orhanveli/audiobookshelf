import { useParams } from '@tanstack/react-router'
import { bookshelfKeys, useSeries } from '@/api/bookshelf'
import { queryClient } from '@/api/query-client'
import { BookShelfToolbar } from '@/components/app/BookShelfToolbar'
import { LazyBookshelf } from '@/components/app/LazyBookshelf'
import { useSocketEvent } from '@/lib/socket'
import { usePlayerStore } from '@/stores/player'

/** Legacy `pages/library/_library/series/_id.vue`; the route loaded the series (with progress and RSS feed). */
export function Page() {
  const streamLibraryItem = usePlayerStore((s) => s.streamLibraryItem)
  const params = useParams({ strict: false, select: (p: { library?: string; id?: string }) => ({ library: p.library ?? '', id: p.id ?? '' }) })
  const { data: series } = useSeries(params.library, params.id)

  // Legacy replaced the series with the socket payload, which has no `progress` or `rssFeed` (kept)
  useSocketEvent('series_updated', (updated) => queryClient.setQueryData(bookshelfKeys.series(params.library, params.id), updated))

  const key = `${params.library}/${params.id}`
  return (
    <div className={`page ${streamLibraryItem ? 'streaming' : ''}`}>
      <BookShelfToolbar key={key} selectedSeries={series ?? null} />
      <LazyBookshelf key={key} page="series-books" seriesId={params.id} />
    </div>
  )
}
