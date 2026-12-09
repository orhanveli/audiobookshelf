import { Link } from '@tanstack/react-router'
import { useEffect } from 'react'
import { useLibraryStats } from '@/api/bookshelf'
import { useCurrentLibrary } from '@/api/libraries'
import { BookShelfToolbar } from '@/components/app/BookShelfToolbar'
import { PreviewIcons } from '@/components/stats/PreviewIcons'
import { encode } from '@/lib/encode'
import { bytesPretty } from '@/lib/format'
import { ApiError } from '@/lib/http'
import { useStrings } from '@/lib/i18n'
import { toast } from '@/lib/toast'
import { useLibraryStore } from '@/stores/library'
import { usePlayerStore } from '@/stores/player'

const nbsp4 = '    '

/** Legacy `pages/library/_library/stats.vue`. */
export function Page() {
  const strings = useStrings()
  const streamLibraryItem = usePlayerStore((s) => s.streamLibraryItem)
  const currentLibraryId = useLibraryStore((s) => s.currentLibraryId)
  const isBookLibrary = useCurrentLibrary()?.mediaType === 'book'
  const { data: libraryStats, error } = useLibraryStats(currentLibraryId)

  useEffect(() => {
    if (!error) return
    console.error('Failed to get library stats', error)
    const errorMsg = error instanceof ApiError ? error.data || 'Unknown Error' : 'Unknown Error'
    toast.error(`Failed to get library stats: ${String(errorMsg)}`)
  }, [error])

  const totalItems = libraryStats?.totalItems || 0
  const top5Genres = libraryStats?.genresWithCount?.slice(0, 5) || []
  const top10LongestItems = libraryStats?.longestItems || []
  const longestItemDuration = top10LongestItems.length ? top10LongestItems[0].duration : 0
  const top10LargestItems = libraryStats?.largestItems || []
  const largestItemSize = top10LargestItems.length ? top10LargestItems[0].size : 0
  const authorsWithCount = libraryStats?.authorsWithCount || []
  const mostUsedAuthorCount = authorsWithCount.length ? authorsWithCount[0].count : 0
  const top10Authors = authorsWithCount.slice(0, 10)

  const bar = (value: number, max: number, className: string) => (
    <div className={className}>
      <div className="bg-yellow-400 h-full rounded-full" style={{ width: Math.round((100 * value) / max) + '%' }} />
    </div>
  )

  return (
    <div className={`page relative ${streamLibraryItem ? 'streaming' : ''}`}>
      <BookShelfToolbar page="library-stats" isHome />
      <div id="bookshelf" className="w-full h-full px-1 py-4 md:p-8 relative overflow-y-auto">
        <div className="w-full max-w-4xl mx-auto">
          {!!totalItems && libraryStats && <PreviewIcons libraryStats={libraryStats} />}

          <div className="flex lg:flex-row flex-wrap justify-between flex-col mt-8">
            <div className="w-80 my-6 mx-auto">
              <h1 className="text-2xl mb-4">{strings.HeaderStatsTop5Genres}</h1>
              {!top5Genres.length && <p>{strings.MessageNoGenres}</p>}
              {top5Genres.map((genre) => (
                <div key={genre.genre} className="w-full py-2">
                  <div className="flex items-end mb-1">
                    <p className="text-2xl font-bold">{Math.round((100 * genre.count) / totalItems)}&nbsp;%</p>
                    <div className="grow" />
                    <Link to="/library/$library/bookshelf/{-$id}" params={{ library: currentLibraryId ?? '' } as never} search={{ filter: 'genres.' + decodeURIComponent(encode(genre.genre)) } as never} className="text-base text-white/70 hover:underline">
                      {genre.genre}
                    </Link>
                  </div>
                  {bar(genre.count, totalItems, 'w-full rounded-full h-3 bg-primary/50 overflow-hidden')}
                </div>
              ))}
            </div>
            {isBookLibrary && (
              <div className="w-80 my-6 mx-auto">
                <h1 className="text-2xl mb-4">{strings.HeaderStatsTop10Authors}</h1>
                {!top10Authors.length && <p>{strings.MessageNoAuthors}</p>}
                {top10Authors.map((author, index) => (
                  <div key={author.id} className="w-full py-2">
                    <div className="flex items-center mb-1">
                      <p className="text-sm text-white/70 w-36 pr-2 truncate">
                        {index + 1}.{nbsp4}
                        <Link to="/author/$id" params={{ id: author.id } as never} className="hover:underline">
                          {author.name}
                        </Link>
                      </p>
                      {bar(author.count, mostUsedAuthorCount, 'grow rounded-full h-2.5 bg-primary/0 overflow-hidden')}
                      <div className="w-4 ml-3">
                        <p className="text-sm font-bold">{author.count}</p>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
            <div className="w-80 my-6 mx-auto">
              <h1 className="text-2xl mb-4">{strings.HeaderStatsLongestItems}</h1>
              {!top10LongestItems.length && <p>{strings.MessageNoItems}</p>}
              {top10LongestItems.map((ab, index) => (
                <div key={index} className="w-full py-2">
                  <div className="flex items-center mb-1">
                    <p className="text-sm text-white/70 w-44 pr-2 truncate">
                      {index + 1}.{nbsp4}
                      <Link to="/item/$id" params={{ id: ab.id } as never} className="hover:underline">
                        {ab.title}
                      </Link>
                    </p>
                    {bar(ab.duration, longestItemDuration, 'grow rounded-full h-2.5 bg-primary/0 overflow-hidden')}
                    <div className="w-4 ml-3">
                      <p className="text-sm font-bold">{(ab.duration / 3600).toFixed(1)}</p>
                    </div>
                  </div>
                </div>
              ))}
            </div>
            <div className="w-80 my-6 mx-auto">
              <h1 className="text-2xl mb-4">{strings.HeaderStatsLargestItems}</h1>
              {!top10LargestItems.length && <p>{strings.MessageNoItems}</p>}
              {top10LargestItems.map((ab, index) => (
                <div key={index} className="w-full py-2">
                  <div className="flex items-center mb-1">
                    <p className="text-sm text-white/70 w-44 pr-2 truncate">
                      {index + 1}.{nbsp4}
                      <Link to="/item/$id" params={{ id: ab.id } as never} className="hover:underline">
                        {ab.title}
                      </Link>
                    </p>
                    {bar(ab.size, largestItemSize, 'grow rounded-full h-2.5 bg-primary/0 overflow-hidden')}
                    <div className="w-4 ml-3">
                      <p className="text-sm font-bold whitespace-nowrap">{bytesPretty(ab.size)}</p>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
