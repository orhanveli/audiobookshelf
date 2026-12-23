import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { matchSearchQuery, searchMatches, updateItemMedia } from '@/api/item-edit'
import { useBookCoverAspectRatio } from '@/api/libraries'
import { useSearchProviders } from '@/api/search-providers'
import type { MatchResult, MatchSeries, SeriesItem } from '@/api/types/item-edit'
import { getLibraryItemCoverSrc } from '@/lib/covers'
import { useFilterData, type ItemEditTabProps } from '@/lib/item-edit'
import { useStrings } from '@/lib/i18n'
import { toast } from '@/lib/toast'
import { BookMatchCard } from '../../../cards/BookMatchCard'
import { PreviewCover } from '../../../covers/PreviewCover'
import { Btn } from '../../../ui/Btn'
import { Checkbox } from '../../../ui/Checkbox'
import { Dropdown } from '../../../ui/Dropdown'
import { MultiSelect } from '../../../ui/MultiSelect'
import { RichTextEditor } from '../../../ui/RichTextEditor'
import { TextInputWithLabel } from '../../../ui/TextInputWithLabel'
import { SeriesInputWidget } from '../../../widgets/SeriesInputWidget'

const usageKeys = ['title', 'subtitle', 'cover', 'author', 'narrator', 'description', 'publisher', 'publishedYear', 'series', 'genres', 'tags', 'language', 'explicit', 'asin', 'isbn', 'abridged', 'itunesPageUrl', 'itunesId', 'feedUrl', 'releaseDate'] as const
export type MatchUsageKey = (typeof usageKeys)[number]
export type MatchUsage = Record<MatchUsageKey, boolean>

/** A result after `selectMatch`: series as chips, genres, tags and narrators as lists. */
export type SelectedMatch = MatchResult & { series?: SeriesItem[]; genres?: string[]; tags?: string[]; narrator?: string[] }

/** Legacy `initSelectedMatchUsage`: every field on, then the saved `selectedMatchUsage` keys that exist. */
export function initSelectedMatchUsage(): MatchUsage {
  const usage = Object.fromEntries(usageKeys.map((k) => [k, true])) as MatchUsage
  try {
    const saved = localStorage.getItem('selectedMatchUsage')
    if (!saved) return usage
    const parsed = JSON.parse(saved) as Record<string, unknown>
    for (const key in parsed) if (usage[key as MatchUsageKey] !== undefined) usage[key as MatchUsageKey] = !!parsed[key]
  } catch (error) {
    console.error('Failed to load saved selectedMatchUsage', error)
  }
  return usage
}

const randomNewId = () => `new-${Math.floor(Math.random() * 10000)}`
const splitList = (v: string) => v.split(',').map((g) => g.trim())

/** Legacy `selectMatch` transforms. */
export function prepareMatch(match: MatchResult): SelectedMatch {
  const m: Record<string, unknown> = { ...match }
  if (match.series) {
    if (!match.series.length) delete m.series
    else m.series = (match.series as MatchSeries[]).map((se) => ({ id: randomNewId(), displayName: se.sequence ? `${se.series} #${se.sequence}` : se.series, name: se.series, sequence: se.sequence || '' }))
  }
  if (match.genres && !Array.isArray(match.genres)) m.genres = splitList(match.genres)
  if (match.tags && !Array.isArray(match.tags)) m.tags = splitList(match.tags)
  if (match.narrator && !Array.isArray(match.narrator)) m.narrator = splitList(match.narrator)
  return m as SelectedMatch
}

/** Legacy `buildMatchUpdatePayload` plus the `cover` → `url` move of `submitMatchUpdate`. */
export function buildMatchUpdatePayload(selectedMatch: SelectedMatch, usage: MatchUsage, isPodcast: boolean): { metadata: Record<string, unknown>; tags?: unknown; url?: unknown } {
  const updatePayload: { metadata: Record<string, unknown>; tags?: unknown; url?: unknown } = { metadata: {} }
  const match = selectedMatch as Record<string, unknown>
  for (const key of Object.keys(usage) as MatchUsageKey[]) {
    const value = match[key]
    if (!usage[key] || !value) continue
    if (key === 'series') {
      if (!Array.isArray(value)) console.error('Invalid series in selectedMatch', value)
      else updatePayload.metadata.series = (value as SeriesItem[]).map((seriesItem) => ({ id: seriesItem.id, name: seriesItem.name, sequence: seriesItem.sequence }))
    } else if (key === 'author' && !isPodcast) {
      const authors = Array.isArray(value) ? (value as string[]) : splitList(value as string).filter((au) => !!au)
      updatePayload.metadata.authors = authors.map((authorName) => ({ id: randomNewId(), name: authorName }))
    } else if (key === 'narrator') updatePayload.metadata.narrators = value
    else if (key === 'genres') updatePayload.metadata.genres = [...(value as string[])]
    else if (key === 'tags') updatePayload.tags = value
    else if (key === 'itunesId') updatePayload.metadata.itunesId = Number(value)
    else updatePayload.metadata[key] = value
  }
  if (updatePayload.metadata.cover) {
    updatePayload.url = updatePayload.metadata.cover
    delete updatePayload.metadata.cover
  }
  return updatePayload
}

/** Legacy `modals/item/tabs/Match.vue`. */
export function Match({ libraryItem, processing, setProcessing, onSelectTab }: ItemEditTabProps) {
  const strings = useStrings()
  const filterData = useFilterData()
  const bookCoverAspectRatio = useBookCoverAspectRatio()
  const providersData = useSearchProviders().data
  const providersLoaded = !!providersData
  const isPodcast = libraryItem.mediaType === 'podcast'
  const media = libraryItem.media
  // Book and podcast metadata keys together (the rows show whichever the match has).
  const mediaMetadata = media.metadata as unknown as Partial<Record<'title' | 'subtitle' | 'author' | 'authorName' | 'narratorName' | 'seriesName' | 'description' | 'descriptionPlain' | 'publisher' | 'publishedYear' | 'language' | 'isbn' | 'asin' | 'itunesId' | 'feedUrl' | 'itunesPageUrl' | 'releaseDate', string | null>> & {
    narrators?: string[]
    series?: SeriesItem[]
    genres?: string[]
    explicit?: boolean | null
    abridged?: boolean | null
  }
  const currentBookDuration = isPodcast ? 0 : ('duration' in media ? media.duration : 0) || 0
  const providers = (isPodcast ? providersData?.podcasts : providersData?.books) ?? []

  const [searchTitle, setSearchTitle] = useState<string | null>(null)
  const [searchAuthor, setSearchAuthor] = useState<string | null>(null)
  const [provider, setProvider] = useState('google')
  const [searchResults, setSearchResults] = useState<MatchResult[]>([])
  const [hasSearched, setHasSearched] = useState(false)
  const [selectedMatch, setSelectedMatch] = useState<SelectedMatch | null>(null)
  const [selectedMatchOrig, setSelectedMatchOrig] = useState<SelectedMatch | null>(null)
  const [savedUsage, setUsage] = useState<MatchUsage>(initSelectedMatchUsage)
  const [emptySubtitleUsed, setEmptySubtitleUsed] = useState(false)
  const [selectAll, setSelectAll] = useState(true)
  // A book result without a subtitle still gets the row, unticked (upstream #5770). Its tick is kept apart from the choices
  // saved in localStorage, so it does not turn the subtitle off for later matches.
  const isEmptySubtitle = !isPodcast && !!selectedMatchOrig && !selectedMatchOrig.subtitle
  const usage = isEmptySubtitle ? { ...savedUsage, subtitle: emptySubtitleUsed } : savedUsage
  const lastSearch = useRef<string | null>(null)
  const waitingForProviders = useRef(false)
  const latest = useRef({ libraryItem, providersData, isPodcast })
  latest.current = { libraryItem, providersData, isPodcast }

  const allOn = (u: MatchUsage) => Object.values(u).findIndex((v) => v == false) < 0

  const runSearch = async (query: { provider: string; title: string; author: string | null }) => {
    const { libraryItem: item, isPodcast: podcast } = latest.current
    const searchQuery = matchSearchQuery({ isPodcast: podcast, provider: query.provider, title: query.title, author: query.author, libraryItemId: item.id })
    if (lastSearch.current === searchQuery) return
    setSearchResults([])
    setProcessing(true)
    lastSearch.current = searchQuery
    let results = await searchMatches(podcast, searchQuery).catch((error) => {
      console.error('Failed', error)
      return [] as MatchResult[]
    })
    results = (results || []).filter((res) => !!res.title)
    if (podcast) {
      // Map to match PodcastMetadata keys
      results = results.map((res) => ({ ...res, itunesPageUrl: res.pageUrl || null, itunesId: res.id || null, author: res.artistName || null, explicit: res.explicit || false }))
    }
    setSearchResults(results)
    setProcessing(false)
    setHasSearched(true)
  }

  const submitSearch = (query: { provider: string; title: string | null; author: string | null }) => {
    if (!query.title) {
      toast.warning(strings.ToastTitleRequired)
      return
    }
    if (!latest.current.isPodcast) {
      try {
        localStorage.setItem('book-provider', query.provider)
      } catch (error) {
        console.error('PersistProvider', error)
      }
    }
    void runSearch({ ...query, title: query.title })
  }

  /** Legacy `getDefaultBookProvider`: the stored provider when it still exists. */
  const getDefaultBookProvider = () => {
    const stored = localStorage.getItem('book-provider')
    if (!stored) return 'google'
    if (!latest.current.providersData?.books.some((p) => p.value === stored)) {
      console.error('Stored book provider does not exist', stored)
      localStorage.removeItem('book-provider')
      return 'google'
    }
    return stored
  }

  const initProviderAndSearch = (title: string | null, author: string | null) => {
    const { libraryItem: item, isPodcast: podcast } = latest.current
    const p = podcast ? 'itunes' : getDefaultBookProvider()
    setProvider(p)
    // Prefer using ASIN if set and using audible provider
    const asin = (item.media.metadata as { asin?: string | null }).asin
    if (p.startsWith('audible') && asin) {
      title = asin
      author = ''
      setSearchTitle(title)
      setSearchAuthor(author)
    }
    if (title) submitSearch({ provider: p, title, author })
  }

  // Legacy `libraryItem` watcher (immediate) → `init`, but only for another item: an update of the shown one (each
  // downloaded episode sends one) must not drop the picked match (upstream #3502).
  useEffect(() => {
    setSelectedMatch(null)
    setSelectedMatchOrig(null)
    const u = initSelectedMatchUsage()
    setUsage(u)
    setSelectAll(allOn(u))
    setSearchResults([])
    setHasSearched(false)
    const title = (libraryItem.media?.metadata?.title as string | null) || null
    if (!title) {
      setSearchTitle(null)
      setSearchAuthor(null)
      return
    }
    const author = mediaMetadata.authorName || ''
    setSearchTitle(title)
    setSearchAuthor(author)
    // Wait for providers to be loaded before setting provider and searching
    if (providersLoaded || isPodcast) {
      waitingForProviders.current = false
      initProviderAndSearch(title, author)
    } else waitingForProviders.current = true
  }, [libraryItem.id])

  // Legacy `providersLoaded` watcher: complete initialization once providers are loaded.
  useEffect(() => {
    if (providersLoaded && waitingForProviders.current) {
      waitingForProviders.current = false
      initProviderAndSearch(searchTitle, searchAuthor)
    }
  }, [providersLoaded])

  const searchTitleLabel = provider.startsWith('audible') ? strings.LabelSearchTitleOrASIN : provider == 'itunes' ? strings.LabelSearchTerm : strings.LabelSearchTitle

  const selectMatch = (match: MatchResult) => {
    const prepared = prepareMatch(match)
    console.log('Select Match', prepared)
    setSelectedMatch(prepared)
    setSelectedMatchOrig(JSON.parse(JSON.stringify(prepared)) as SelectedMatch)
    setEmptySubtitleUsed(false)
  }
  const clearSelectedMatch = () => {
    setSelectedMatch(null)
    setSelectedMatchOrig(null)
  }
  const setMatchField = (field: string, value: unknown) => setSelectedMatch((m) => (m ? ({ ...m, [field]: Array.isArray(value) ? [...value] : value } as SelectedMatch) : m))
  const toggleUsage = (key: MatchUsageKey, v: boolean) => {
    if (key === 'subtitle' && isEmptySubtitle) return setEmptySubtitleUsed(v)
    const u = { ...savedUsage, [key]: v }
    setUsage(u)
    setSelectAll(allOn(u))
  }
  const selectAllToggled = (v: boolean) => {
    setSelectAll(v)
    setEmptySubtitleUsed(v)
    setUsage(Object.fromEntries(usageKeys.map((k) => [k, v])) as MatchUsage)
  }

  const submitMatchUpdate = async (e: FormEvent) => {
    e.preventDefault()
    if (!selectedMatch) return
    const updatePayload = buildMatchUpdatePayload(selectedMatch, usage, isPodcast)
    console.log('Match payload', updatePayload)
    setProcessing(true)
    // Persist in local storage
    localStorage.setItem('selectedMatchUsage', JSON.stringify(savedUsage))
    const updateResult = await updateItemMedia(libraryItem.id, updatePayload).catch((error) => {
      console.error('Failed to update', error)
      return false as const
    })
    if (updateResult) {
      if (updateResult.updated) toast.success(strings.ToastItemDetailsUpdateSuccess)
      else toast.info(strings.ToastNoUpdatesNecessary)
      clearSelectedMatch()
      onSelectTab('details')
    } else toast.error(strings.ToastFailedToUpdate)
    setProcessing(false)
  }

  const currently = (field: string, value: unknown, text: ReactNode) => (
    <p className="text-xs ml-1 text-white/60">
      {strings.LabelCurrently}{' '}
      <a
        title={strings.LabelClickToUseCurrentValue}
        className="cursor-pointer hover:underline"
        onClick={(e) => {
          e.stopPropagation()
          setMatchField(field, value)
        }}
      >
        {text}
      </a>
    </p>
  )
  const usageBox = (key: MatchUsageKey) => <Checkbox value={usage[key]} onChange={(v) => toggleUsage(key, v)} checkboxBg="bg" />
  const textRow = (key: MatchUsageKey, label: string, current: unknown, opts: { type?: string } = {}) =>
    (!!selectedMatchOrig?.[key] || (key === 'subtitle' && isEmptySubtitle)) && (
      <div className="flex items-center py-2">
        {usageBox(key)}
        <div className="grow ml-4">
          <TextInputWithLabel value={selectedMatch?.[key] as string | number | null} onChange={(v) => setMatchField(key, v)} disabled={!usage[key]} label={label} type={opts.type} />
          {!!current && currently(key, current, String(current))}
        </div>
      </div>
    )
  const boolRow = (key: 'explicit' | 'abridged', label: string, checked: string, unchecked: string) => {
    const current = mediaMetadata[key] as boolean | null | undefined
    return (
      selectedMatchOrig?.[key] != null && (
        <div className={`flex items-center pb-2 ${current == null ? 'pt-2' : ''}`}>
          {usageBox(key)}
          <div className={`grow ml-4 ${current != null ? 'pt-4' : ''}`}>
            <Checkbox value={!!selectedMatch?.[key]} onChange={(v) => setMatchField(key, v)} label={label} disabled={!usage[key]} checkboxBg={!usage[key] ? 'bg' : 'primary'} borderColor="gray-600" labelClass="pl-2 text-base font-semibold" />
            {current != null && (
              <p className="text-xs ml-1 text-white/60">
                {strings.LabelCurrently} {current ? checked : unchecked}
              </p>
            )}
          </div>
        </div>
      )
    )
  }

  const currentCoverSrc = getLibraryItemCoverSrc(libraryItem, null, true)
  const currentAuthor = isPodcast ? (mediaMetadata.author as string | null) : mediaMetadata.authorName
  const descriptionPlain = mediaMetadata.descriptionPlain ?? ''
  const genres = [...new Set([...(filterData.genres || []), ...(selectedMatch?.genres || [])])]
  const currentGenres = mediaMetadata.genres as string[] | undefined

  return (
    <div id="match-wrapper" className="w-full h-full overflow-hidden px-2 md:px-4 py-4 md:py-6 relative">
      <form
        onSubmit={(e) => {
          e.preventDefault()
          submitSearch({ provider, title: searchTitle, author: searchAuthor })
        }}
      >
        <div className="flex flex-wrap md:flex-nowrap items-center justify-start -mx-1">
          {providersLoaded && (
            <div className="w-36 px-1">
              <Dropdown value={provider} onChange={setProvider} items={providers} label={strings.LabelProvider} small />
            </div>
          )}
          <div className="grow md:w-72 px-1">
            <TextInputWithLabel value={searchTitle} onChange={setSearchTitle} label={searchTitleLabel} placeholder={strings.PlaceholderSearch} />
          </div>
          <div className="w-60 md:w-72 px-1" style={{ display: provider != 'itunes' ? undefined : 'none' }}>
            <TextInputWithLabel value={searchAuthor} onChange={setSearchAuthor} label={strings.LabelAuthor} />
          </div>
          <Btn className="mt-5 ml-1" type="submit">
            {strings.ButtonSearch}
          </Btn>
        </div>
      </form>
      <div className="flex h-full items-center justify-center" style={{ display: processing ? undefined : 'none' }}>
        <p>{strings.MessageLoading}</p>
      </div>
      <div className="flex h-full items-center justify-center" style={{ display: !processing && !searchResults.length && hasSearched ? undefined : 'none' }}>
        <p>{strings.MessageNoResults}</p>
      </div>
      <div className="w-full max-h-full overflow-y-auto overflow-x-hidden h-[calc(100%-124px)] md:h-[calc(100%-80px)] mt-4" style={{ display: !processing ? undefined : 'none' }}>
        {searchResults.map((res, index) => (
          <BookMatchCard key={index} book={res} currentBookDuration={currentBookDuration} isPodcast={isPodcast} onSelect={selectMatch} />
        ))}
      </div>
      {selectedMatchOrig && selectedMatch && (
        <div className="absolute top-0 left-0 w-full bg-bg h-full px-2 py-6 md:p-8 max-h-full overflow-y-auto overflow-x-hidden">
          <div className="flex mb-4">
            <div className="w-8 h-8 rounded-full hover:bg-white/10 flex items-center justify-center cursor-pointer" onClick={clearSelectedMatch}>
              <span className="material-symbols text-3xl">arrow_back</span>
            </div>
            <p className="text-xl pl-3">{strings.HeaderUpdateDetails}</p>
          </div>
          <Checkbox value={selectAll} onChange={selectAllToggled} label={strings.LabelSelectAll} checkboxBg="bg" />
          <form onSubmit={(e) => void submitMatchUpdate(e)}>
            {selectedMatchOrig.cover && (
              <div className="flex flex-wrap md:flex-nowrap items-center justify-center">
                <div className="flex grow items-center py-2">
                  {usageBox('cover')}
                  <TextInputWithLabel value={selectedMatch.cover} disabled={!usage.cover} readonly label={strings.LabelCover} className="grow mx-4" />
                </div>
                <div className="flex py-2">
                  <div>
                    <p className="text-center text-gray-200">{strings.LabelNew}</p>
                    <a href={selectedMatch.cover ?? undefined} target="_blank" rel="noreferrer" className="bg-primary">
                      <PreviewCover src={selectedMatch.cover} width={100} bookCoverAspectRatio={bookCoverAspectRatio} />
                    </a>
                  </div>
                  {media.coverPath && (
                    <div className="ml-0.5">
                      <p className="text-center text-gray-200">{strings.LabelCurrent}</p>
                      <a href={currentCoverSrc} target="_blank" rel="noreferrer" className="bg-primary">
                        <PreviewCover src={currentCoverSrc} width={100} bookCoverAspectRatio={bookCoverAspectRatio} />
                      </a>
                    </div>
                  )}
                </div>
              </div>
            )}
            {textRow('title', strings.LabelTitle, mediaMetadata.title)}
            {textRow('subtitle', strings.LabelSubtitle, mediaMetadata.subtitle)}
            {selectedMatchOrig.author && (
              <div className="flex items-center py-2">
                {usageBox('author')}
                <div className="grow ml-4">
                  <TextInputWithLabel value={selectedMatch.author} onChange={(v) => setMatchField('author', v)} disabled={!usage.author} label={strings.LabelAuthor} />
                  {!!(mediaMetadata.authorName || (isPodcast && mediaMetadata.author)) && currently('author', currentAuthor, currentAuthor)}
                </div>
              </div>
            )}
            {selectedMatchOrig.narrator && (
              <div className="flex items-center py-2">
                {usageBox('narrator')}
                <div className="grow ml-4">
                  <MultiSelect value={selectedMatch.narrator ?? []} onChange={(v) => setMatchField('narrator', v)} items={filterData.narrators || []} disabled={!usage.narrator} label={strings.LabelNarrators} />
                  {!!mediaMetadata.narratorName && currently('narrator', mediaMetadata.narrators, mediaMetadata.narratorName as string)}
                </div>
              </div>
            )}
            {selectedMatchOrig.description && (
              <div className="flex items-center py-2">
                {usageBox('description')}
                <div className="grow ml-4">
                  <RichTextEditor value={selectedMatch.description} onChange={(v) => setMatchField('description', v)} disabled={!usage.description} label={strings.LabelDescription} />
                  {!!mediaMetadata.description && currently('description', mediaMetadata.description, descriptionPlain.substr(0, 100) + (descriptionPlain.length > 100 ? '...' : ''))}
                </div>
              </div>
            )}
            {textRow('publisher', strings.LabelPublisher, mediaMetadata.publisher)}
            {textRow('publishedYear', strings.LabelPublishYear, mediaMetadata.publishedYear)}
            {selectedMatchOrig.series && (
              <div className="flex items-center py-2">
                {usageBox('series')}
                <div className="grow ml-4">
                  <SeriesInputWidget value={selectedMatch.series ?? []} onChange={(v) => setMatchField('series', v)} disabled={!usage.series} />
                  {!!mediaMetadata.seriesName && currently('series', mediaMetadata.series, mediaMetadata.seriesName as string)}
                </div>
              </div>
            )}
            {!!selectedMatchOrig.genres?.length && (
              <div className="flex items-center py-2">
                {usageBox('genres')}
                <div className="grow ml-4">
                  <MultiSelect value={selectedMatch.genres ?? []} onChange={(v) => setMatchField('genres', v)} items={genres} disabled={!usage.genres} label={strings.LabelGenres} />
                  {!!currentGenres?.length && currently('genres', currentGenres, currentGenres.join(', '))}
                </div>
              </div>
            )}
            {selectedMatchOrig.tags && (
              <div className="flex items-center py-2">
                {usageBox('tags')}
                <div className="grow ml-4">
                  <MultiSelect value={selectedMatch.tags ?? []} onChange={(v) => setMatchField('tags', v)} items={filterData.tags || []} disabled={!usage.tags} label={strings.LabelTags} />
                  {!!media.tags?.length && currently('tags', media.tags, media.tags.join(', '))}
                </div>
              </div>
            )}
            {textRow('language', strings.LabelLanguage, mediaMetadata.language)}
            {textRow('isbn', 'ISBN', mediaMetadata.isbn)}
            {textRow('asin', 'ASIN', mediaMetadata.asin)}
            {textRow('itunesId', 'iTunes ID', mediaMetadata.itunesId, { type: 'number' })}
            {textRow('feedUrl', 'RSS Feed URL', mediaMetadata.feedUrl)}
            {textRow('itunesPageUrl', 'iTunes Page URL', mediaMetadata.itunesPageUrl)}
            {textRow('releaseDate', strings.LabelReleaseDate, mediaMetadata.releaseDate)}
            {boolRow('explicit', strings.LabelExplicit, strings.LabelExplicitChecked, strings.LabelExplicitUnchecked)}
            {boolRow('abridged', strings.LabelAbridged, strings.LabelAbridgedChecked, strings.LabelAbridgedUnchecked)}

            <div className="flex items-center justify-end py-2">
              <Btn color="bg-success" type="submit">
                {strings.ButtonSubmit}
              </Btn>
            </div>
          </form>
        </div>
      )}
    </div>
  )
}
