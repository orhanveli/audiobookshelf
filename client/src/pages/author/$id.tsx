import { useQuery } from '@tanstack/react-query'
import { Link, useNavigate, useParams } from '@tanstack/react-router'
import { useLayoutEffect, useRef, useState } from 'react'
import { authorQuery } from '@/api/authors'
import type { AuthorWithItems } from '@/api/types/collections'
import { AuthorImage } from '@/components/covers/AuthorImage'
import { ItemSlider } from '@/components/widgets/ItemSlider'
import { cn } from '@/lib/cn'
import { Constants } from '@/lib/constants'
import { encode } from '@/lib/encode'
import { useStrings } from '@/lib/i18n'
import { userCan } from '@/lib/permissions'
import { useSocketEvent } from '@/lib/socket'
import { useLibraryStore } from '@/stores/library'
import { usePlayerStore } from '@/stores/player'
import { useSession } from '@/stores/session'
import { useUiStore } from '@/stores/ui'
import './$id.css'

/** Legacy `pages/author/_id.vue`. The route loaded the author; the page keeps its own copy like legacy's `data`. */
export function Page() {
  const { id } = useParams({ from: '/_authed/author/$id' })
  const { data } = useQuery({ ...authorQuery(id), enabled: false })
  if (!data) return null
  return <AuthorPage key={id} initialAuthor={data} />
}

function AuthorPage({ initialAuthor }: { initialAuthor: AuthorWithItems }) {
  const strings = useStrings()
  const navigate = useNavigate()
  const userCanUpdate = useSession((s) => userCan(s.user, 'update'))
  const currentLibraryId = useLibraryStore((s) => s.currentLibraryId)
  const streamLibraryItem = usePlayerStore((s) => s.streamLibraryItem)
  const [author, setAuthor] = useState(initialAuthor)
  const [isDescriptionClamped, setIsDescriptionClamped] = useState(false)
  const [showFullDescription, setShowFullDescription] = useState(false)
  const descriptionRef = useRef<HTMLParagraphElement>(null)

  const libraryItems = author.libraryItems || []
  const authorSeries = author.series || []

  // Legacy `checkDescriptionClamped` on mount and after an update.
  useLayoutEffect(() => {
    const el = descriptionRef.current
    if (el) setIsDescriptionClamped(el.scrollHeight > el.clientHeight)
  }, [author])

  useSocketEvent('author_updated', (updated) => {
    if (updated.id !== author.id) return
    console.log('Author was updated', updated)
    setAuthor({ ...updated, series: authorSeries, libraryItems })
  })
  useSocketEvent('author_removed', (removed) => {
    if (removed.id !== author.id) return
    console.warn('Author was removed')
    void navigate({ to: '/library/$library/bookshelf/{-$id}', params: { library: String(currentLibraryId), id: 'authors' }, replace: true })
  })

  return (
    <div id="page-wrapper" className={cn('bg-bg page overflow-y-auto p-4 md:p-8', streamLibraryItem && 'streaming')}>
      <div className="max-w-6xl mx-auto">
        <div className="flex flex-wrap sm:flex-nowrap justify-center mb-6">
          <div className="w-48 min-w-48">
            <div className="w-full h-60">
              {/* Legacy passed `rounded-sm="0"`, not the `rounded` prop, so the default `lg` corners apply (ledger) */}
              <AuthorImage author={author} />
            </div>
          </div>
          <div className="grow py-4 sm:py-0 px-4 md:px-8">
            <div className="flex items-center mb-8">
              <h1 className="text-2xl">{author.name}</h1>
              {userCanUpdate && (
                <button aria-label={strings.LabelEdit} className="w-8 h-8 rounded-full flex items-center justify-center mx-4 cursor-pointer text-gray-300 hover:text-warning transform hover:scale-125 duration-100" onClick={() => useUiStore.getState().openGlobalModal({ kind: 'editAuthor', author })}>
                  <span className="material-symbols text-base">edit</span>
                </button>
              )}
            </div>

            {author.description && <p className="text-white/60 uppercase text-xs mb-2">{strings.LabelDescription}</p>}
            <p ref={descriptionRef} id="author-description" className={cn('text-white max-w-3xl text-base whitespace-pre-wrap', showFullDescription && 'show-full')}>
              {author.description}
            </p>
            {isDescriptionClamped && (
              <button className="py-0.5 flex items-center text-slate-300 hover:text-white" onClick={() => setShowFullDescription(!showFullDescription)}>
                {showFullDescription ? strings.ButtonReadLess : strings.ButtonReadMore} <span className="material-symbols text-xl pl-1">{showFullDescription ? 'expand_less' : 'expand_more'}</span>
              </button>
            )}
          </div>
        </div>

        <div className="py-4">
          <ItemSlider
            items={libraryItems}
            shelfId="author-books"
            bookshelfView={Constants.BookshelfView.AUTHOR}
            title={
              // Legacy linked `?filter=authors.<$encode(id)>` and Vue Router decoded it: the search holds the bare base64.
              <Link to="/library/$library/bookshelf/{-$id}" params={{ library: String(currentLibraryId), id: undefined }} search={{ filter: `authors.${decodeURIComponent(encode(author.id))}` }} className="hover:underline">
                <h2 className="text-lg">
                  {libraryItems.length} {strings.LabelBooks}
                </h2>
              </Link>
            }
          />
        </div>

        {authorSeries.map((series) => (
          <div key={series.id} className="py-4">
            <ItemSlider
              items={series.items}
              shelfId={series.id}
              bookshelfView={Constants.BookshelfView.AUTHOR}
              title={
                <>
                  <Link to="/library/$library/series/{-$id}" params={{ library: String(currentLibraryId), id: series.id }} className="hover:underline">
                    <h2 className="text-lg">{series.name}</h2>
                  </Link>
                  <p className="text-white/40 text-base px-2">{strings.LabelSeries}</p>
                </>
              }
            />
          </div>
        ))}
      </div>
    </div>
  )
}
