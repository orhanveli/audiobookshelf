import { useState } from 'react'
import type { MatchResult, MatchSeries } from '@/api/types/item-edit'
import { elapsedPrettyExtended } from '@/lib/format'
import { getString, useStrings } from '@/lib/i18n'
import { ExplicitIndicator } from '../widgets/ExplicitIndicator'

export interface BookMatchCardProps {
  book: MatchResult
  isPodcast?: boolean
  currentBookDuration?: number
  /** Gets a copy of `book` with `cover` set to the selected cover. */
  onSelect: (book: MatchResult) => void
}

/** Legacy `cards/BookMatchCard.vue`: one metadata search result. */
export function BookMatchCard({ book, isPodcast, currentBookDuration, onSelect }: BookMatchCardProps) {
  const strings = useStrings()
  const bookCovers = book.covers || []
  const [selectedCover, setSelectedCover] = useState<string | null>(() => (bookCovers.length ? bookCovers[0] : book.cover || null))
  const bookDuration = (book.duration || 0) * 60

  const bookDurationComparison = (() => {
    if (!book.duration || !currentBookDuration) return ''
    const currentBookDurationMinutes = Math.floor(currentBookDuration / 60)
    let differenceInMinutes = currentBookDurationMinutes - book.duration
    if (differenceInMinutes < 0) {
      differenceInMinutes = Math.abs(differenceInMinutes)
      return getString('LabelDurationComparisonLonger', [elapsedPrettyExtended(differenceInMinutes * 60, false, false)])
    } else if (differenceInMinutes > 0) {
      return getString('LabelDurationComparisonShorter', [elapsedPrettyExtended(differenceInMinutes * 60, false, false)])
    }
    return strings.LabelDurationComparisonExactMatch
  })()

  const selectMatch = () => onSelect({ ...book, cover: selectedCover })
  const genres = book.genres as string[] | null | undefined

  return (
    <div className="w-full border-b border-gray-700 pb-2">
      <div className="flex py-1 hover:bg-gray-300/10 cursor-pointer" onClick={selectMatch}>
        <div className="min-w-12 max-w-12 md:min-w-20 md:max-w-20">
          <div className="w-full bg-primary">{selectedCover ? <img src={selectedCover} className="h-full w-full object-contain" /> : <div className="w-12 h-12 md:w-20 md:h-20 bg-primary" />}</div>
        </div>
        {!isPodcast ? (
          <div className="px-2 md:px-4 grow">
            <div className="flex items-center">
              <h1 className="text-sm md:text-base">{book.title}</h1>
              <div className="grow" />
              <p className="text-sm md:text-base">{book.publishedYear}</p>
            </div>

            <div className="flex items-center">
              <div>
                {book.author && <p className="text-gray-300 text-xs md:text-sm">{getString('LabelByAuthor', [book.author])}</p>}
                {book.narrator && (
                  <p className="text-gray-400 text-xs">
                    {strings.LabelNarrators}: {String(book.narrator)}
                  </p>
                )}
                {!!book.duration && (
                  <p className="text-gray-400 text-xs">
                    {strings.LabelDuration}: {elapsedPrettyExtended(bookDuration, false)} {bookDurationComparison}
                  </p>
                )}
              </div>
              <div className="grow" />
              {!!book.matchConfidence && (
                <div className={`rounded-full px-2 py-1 text-xs whitespace-nowrap text-white ${book.matchConfidence > 0.95 ? 'bg-success/80' : 'bg-info/80'}`}>
                  {strings.LabelMatchConfidence}: {(book.matchConfidence * 100).toFixed(0)}%
                </div>
              )}
            </div>

            {!!book.series?.length && (
              <div className="flex py-1 -mx-1">
                {(book.series as MatchSeries[]).map((series, index) => (
                  <div key={index} className="bg-white/10 rounded-full px-1 py-0.5 mx-1">
                    <p className="leading-3 text-xs text-gray-400">
                      {series.series}
                      {series.sequence && <span>&nbsp;#{series.sequence}</span>}
                    </p>
                  </div>
                ))}
              </div>
            )}
            <div className="w-full max-h-12 overflow-hidden">
              <p className="text-gray-500 text-xs">{book.descriptionPlain}</p>
            </div>
          </div>
        ) : (
          <div className="px-4 grow">
            <h1>
              <div className="flex items-center">
                {book.title}
                {book.explicit && <ExplicitIndicator />}
              </div>
            </h1>
            <p className="text-base text-gray-300 whitespace-nowrap truncate">{getString('LabelByAuthor', [book.author ?? ''])}</p>
            {genres && <p className="text-xs text-gray-400 leading-5">{genres.join(', ')}</p>}
            <p className="text-xs text-gray-400 leading-5">{book.trackCount} Episodes</p>
          </div>
        )}
      </div>
      {bookCovers.length > 1 && (
        <div className="flex">
          {bookCovers.map((cover) => (
            <div key={cover} className={`border-2 hover:border-yellow-300 border-transparent ${cover === selectedCover ? 'border-yellow-200' : ''}`} onMouseDown={(e) => e.stopPropagation()} onMouseUp={(e) => e.stopPropagation()} onClick={(e) => (e.stopPropagation(), setSelectedCover(cover))}>
              <img src={cover} className="h-20 w-12 object-cover mr-1" />
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
