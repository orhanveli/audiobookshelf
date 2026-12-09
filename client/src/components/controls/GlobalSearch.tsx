import { Link, useNavigate } from '@tanstack/react-router'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { LibrarySearchResults } from '@/api/types/library'
import { encode } from '@/lib/encode'
import { api } from '@/lib/http'
import { useStrings } from '@/lib/i18n'
import { useLibraryStore } from '@/stores/library'
import { AuthorSearchCard } from '../cards/AuthorSearchCard'
import { EpisodeSearchCard } from '../cards/EpisodeSearchCard'
import { GenreSearchCard } from '../cards/GenreSearchCard'
import { ItemSearchCard } from '../cards/ItemSearchCard'
import { NarratorSearchCard } from '../cards/NarratorSearchCard'
import { SeriesSearchCard } from '../cards/SeriesSearchCard'
import { TagSearchCard } from '../cards/TagSearchCard'
import { TextInput } from '../ui/TextInput'
import './GlobalSearch.css'

const empty: Required<LibrarySearchResults> = { book: [], podcast: [], episodes: [], authors: [], series: [], tags: [], genres: [], narrators: [] }
const optionClass = 'text-gray-50 select-none relative cursor-pointer hover:bg-black-400 py-1'

/** Legacy `controls/GlobalSearch.vue`: the app bar search box and its results menu (3 per kind). */
export function GlobalSearch({ className }: { className?: string }) {
  const strings = useStrings()
  const navigate = useNavigate()
  const currentLibraryId = useLibraryStore((s) => s.currentLibraryId)
  const [search, setSearch] = useState<string | null>(null)
  const [showMenu, setShowMenu] = useState(false)
  const [isTyping, setIsTyping] = useState(false)
  const [isFetching, setIsFetching] = useState(false)
  const [lastSearch, setLastSearch] = useState<string | null>(null)
  const [results, setResults] = useState(empty)
  const inputRef = useRef<HTMLInputElement>(null)
  const searchTimeout = useRef<ReturnType<typeof setTimeout>>(undefined)
  const focusTimeout = useRef<ReturnType<typeof setTimeout>>(undefined)
  // Legacy compared live `isTyping` / `isFetching` data inside its timers; refs keep the latest values for them.
  const typingRef = useRef(false)
  const fetchingRef = useRef(false)

  useEffect(
    () => () => {
      clearTimeout(searchTimeout.current)
      clearTimeout(focusTimeout.current)
    },
    []
  )

  const setTyping = (v: boolean) => setIsTyping((typingRef.current = v))
  const setFetching = (v: boolean) => setIsFetching((fetchingRef.current = v))

  const clearResults = () => {
    setSearch(null)
    setLastSearch(null)
    setResults(empty)
    setShowMenu(false)
    setFetching(false)
    setTyping(false)
    clearTimeout(searchTimeout.current)
    setTimeout(() => inputRef.current?.blur())
  }

  const runSearch = async (value: string) => {
    setLastSearch(value)
    if (!value) return
    setFetching(true)
    const searchResults = await api.get<LibrarySearchResults>(`/api/libraries/${currentLibraryId}/search`, { query: { q: value, limit: 3 } }).catch((error) => {
      console.error('Search error', error)
      return {} as LibrarySearchResults
    })
    // Search was canceled
    if (!fetchingRef.current) return
    setResults({ ...empty, ...searchResults })
    setFetching(false)
  }

  const inputUpdate = (val: string) => {
    setSearch(val)
    clearTimeout(searchTimeout.current)
    if (!val) {
      setLastSearch('')
      setTyping(false)
      return
    }
    setTyping(true)
    searchTimeout.current = setTimeout(() => {
      // Canceled search
      if (!typingRef.current) return
      setTyping(false)
      void runSearch(val)
    }, 750)
  }

  const submitSearch = () => {
    if (!search) return
    const q = search
    clearResults()
    void navigate({ to: `/library/${currentLibraryId}/search`, search: { q } })
  }

  const { book, podcast, episodes, authors, series, tags, genres, narrators } = results
  const totalResults = book.length + series.length + authors.length + tags.length + genres.length + podcast.length + narrators.length + episodes.length

  const heading = (show: boolean, text: string, spacing = 'mb-1 mt-3') => show && <p className={`uppercase text-xs text-gray-400 ${spacing} px-1 font-semibold`}>{text}</p>
  const option = (key: string, to: string, card: ReactNode, search?: Record<string, string>) => (
    <li key={key} className={optionClass} role="option" onClick={clearResults}>
      <Link to={to} search={search}>
        {card}
      </Link>
    </li>
  )

  return (
    <div className={className}>
      <div className="w-full relative sm:w-80">
        <form
          role="search"
          onSubmit={(e) => {
            e.preventDefault()
            submitSearch()
          }}
        >
          <TextInput
            ref={inputRef}
            value={search}
            placeholder={strings.PlaceholderSearch}
            onChange={inputUpdate}
            onFocus={() => setShowMenu(true)}
            onBlur={() => {
              clearTimeout(focusTimeout.current)
              focusTimeout.current = setTimeout(() => setShowMenu(false), 100)
            }}
            className="w-full h-8 text-sm"
          />
        </form>
        <button aria-hidden={!search} className="absolute top-0 right-0 bottom-0 h-full flex items-center px-2 text-gray-400 cursor-pointer" onClick={clearResults}>
          {!search ? (
            <span className="material-symbols" style={{ fontSize: '1.2rem' }}>
              &#xe8b6;
            </span>
          ) : (
            <span className="material-symbols" style={{ fontSize: '1.2rem' }}>
              close
            </span>
          )}
        </button>
      </div>
      <div
        className="absolute z-40 -mt-px w-full max-w-64 sm:max-w-80 sm:w-80 bg-bg border border-black-200 shadow-lg rounded-md py-1 px-2 text-base ring-1 ring-black/5 overflow-auto focus:outline-hidden sm:text-sm globalSearchMenu"
        style={showMenu && (lastSearch || isTyping) ? undefined : { display: 'none' }}
        onMouseDown={(e) => {
          e.stopPropagation()
          e.preventDefault()
        }}
      >
        <ul className="h-full w-full" role="listbox" aria-labelledby="listbox-label">
          {isTyping ? (
            <li className="py-2 px-2">
              <p>{strings.MessageThinking}</p>
            </li>
          ) : isFetching ? (
            <li className="py-2 px-2">
              <p>{strings.MessageFetching}</p>
            </li>
          ) : !totalResults ? (
            <li className="py-2 px-2">
              <p>{strings.MessageNoResults}</p>
            </li>
          ) : (
            <>
              {heading(!!book.length, strings.LabelBooks, 'my-1')}
              {book.map((item) => option(item.libraryItem.id, `/item/${item.libraryItem.id}`, <ItemSearchCard libraryItem={item.libraryItem} />))}

              {heading(!!podcast.length, strings.LabelPodcasts, 'my-1')}
              {podcast.map((item) => option(item.libraryItem.id, `/item/${item.libraryItem.id}`, <ItemSearchCard libraryItem={item.libraryItem} />))}

              {heading(!!episodes.length, strings.LabelEpisodes, 'my-1')}
              {episodes.map((item) => option(item.libraryItem.recentEpisode.id, `/item/${item.libraryItem.id}`, <EpisodeSearchCard episode={item.libraryItem.recentEpisode} libraryItem={item.libraryItem} />))}

              {heading(!!authors.length, strings.LabelAuthors)}
              {authors.map((item) => option(item.id, `/author/${item.id}`, <AuthorSearchCard author={item} />))}

              {heading(!!series.length, strings.LabelSeries)}
              {series.map((item) => option(item.series.id, `/library/${currentLibraryId}/series/${item.series.id}`, <SeriesSearchCard series={item.series} bookItems={item.books} />))}

              {/* Legacy linked ?filter=<group>.<$encode(value)> and Vue Router decoded it once: the search holds the bare base64 (P4-R25). */}
              {heading(!!tags.length, strings.LabelTags)}
              {tags.map((item) => option(`tag.${item.name}`, `/library/${currentLibraryId}/bookshelf`, <TagSearchCard tag={item.name} numItems={item.numItems} />, { filter: `tags.${decodeURIComponent(encode(item.name))}` }))}

              {heading(!!genres.length, strings.LabelGenres)}
              {genres.map((item) => option(`genre.${item.name}`, `/library/${currentLibraryId}/bookshelf`, <GenreSearchCard genre={item.name} numItems={item.numItems} />, { filter: `genres.${decodeURIComponent(encode(item.name))}` }))}

              {heading(!!narrators.length, strings.LabelNarrators)}
              {narrators.map((narrator) => option(narrator.name, `/library/${currentLibraryId}/bookshelf`, <NarratorSearchCard narrator={narrator.name} numBooks={narrator.numBooks} />, { filter: `narrators.${decodeURIComponent(encode(narrator.name))}` }))}
            </>
          )}
        </ul>
      </div>
    </div>
  )
}
