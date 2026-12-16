import { useSearch } from '@tanstack/react-router'
import { useLibrarySearch } from '@/api/bookshelf'
import { BookShelfCategorized } from '@/components/app/BookShelfCategorized'
import { BookShelfToolbar } from '@/components/app/BookShelfToolbar'
import { getString } from '@/lib/i18n'
import { useLibraryStore } from '@/stores/library'
import { usePlayerStore } from '@/stores/player'

/** Legacy `pages/library/_library/search.vue`. */
export function Page() {
  // The route's `ensureLibrary` made `params.library` current
  const libraryId = useLibraryStore((s) => s.currentLibraryId) ?? ''
  const query = useSearch({ strict: false, select: (s: { q?: string }) => s.q ?? '' })
  const streamLibraryItem = usePlayerStore((s) => s.streamLibraryItem)
  // Legacy `asyncData` blocked the page until the search answered
  const { data: results } = useLibrarySearch(libraryId, query)
  if (!results) return null
  const hasResults = Object.values(results).some((r) => !!r && r.length)

  return (
    <div className={`page ${streamLibraryItem ? 'streaming' : ''}`}>
      <BookShelfToolbar isHome page="search" searchQuery={query} />
      {hasResults ? (
        <BookShelfCategorized search results={results} />
      ) : (
        <div className="w-full py-16">
          <p className="text-xl text-center">{getString('MessageNoSearchResultsFor', [query])}</p>
        </div>
      )}
    </div>
  )
}
