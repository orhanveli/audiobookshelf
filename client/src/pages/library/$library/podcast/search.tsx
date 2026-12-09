import { useNavigate, useParams } from '@tanstack/react-router'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useCurrentLibrary } from '@/api/libraries'
import { getPodcastFeed, parseOpml, searchPodcasts, usePodcastTitles } from '@/api/podcasts'
import type { ItunesPodcast, OpmlFeed, PodcastFeed } from '@/api/types/podcasts'
import { BookShelfToolbar } from '@/components/app/BookShelfToolbar'
import { NewModal } from '@/components/modals/podcast/NewModal'
import { OpmlFeedsModal } from '@/components/modals/podcast/OpmlFeedsModal'
import { Btn } from '@/components/ui/Btn'
import { FileInput } from '@/components/ui/FileInput'
import { LoadingIndicator } from '@/components/ui/LoadingIndicator'
import { TextInput } from '@/components/ui/TextInput'
import { AlreadyInLibraryIndicator } from '@/components/widgets/AlreadyInLibraryIndicator'
import { ExplicitIndicator } from '@/components/widgets/ExplicitIndicator'
import { getString, useStrings } from '@/lib/i18n'
import { toast } from '@/lib/toast'
import { usePlayerStore } from '@/stores/player'

/** Legacy `pages/library/_library/podcast/search.vue`: find podcasts on iTunes or by RSS URL, or import an OPML file (admins only). */
export function Page() {
  const strings = useStrings()
  const navigate = useNavigate()
  const { library: libraryId } = useParams({ from: '/_authed/library/$library/podcast/search' })
  const streaming = usePlayerStore((s) => !!s.streamLibraryItem)
  const librarySettings = useCurrentLibrary()?.settings
  const titles = usePodcastTitles(libraryId)
  const fileInput = useRef<{ reset: () => void }>(null)
  const [searchInput, setSearchInput] = useState('')
  const [results, setResults] = useState<ItunesPodcast[]>([])
  const [termSearched, setTermSearched] = useState('')
  const [busy, setBusy] = useState(false)
  const [showNewPodcastModal, setShowNewPodcastModal] = useState(false)
  const [selectedPodcast, setSelectedPodcast] = useState<ItunesPodcast | null>(null)
  const [selectedPodcastFeed, setSelectedPodcastFeed] = useState<PodcastFeed | null>(null)
  const [showOPMLFeedsModal, setShowOPMLFeedsModal] = useState(false)
  const [opmlFeeds, setOpmlFeeds] = useState<OpmlFeed[]>([])
  // Legacy `processing` was also on while the podcast titles loaded.
  const processing = busy || titles.isFetching
  useEffect(() => {
    // Legacy then threw reading `podcasts` of its `[]` fallback (ledger row); here the list stays empty.
    if (titles.isError) console.error('Failed to fetch podcasts', titles.error)
  }, [titles.isError, titles.error])
  const existentPodcasts = (titles.data?.podcasts ?? []).map((p) => ({ title: p.title.toLowerCase(), itunesId: p.itunesId, id: p.libraryItemId }))

  const opmlFileUpload = async (file: File) => {
    setBusy(true)
    const txt = await file.text()
    fileInput.current?.reset()

    // Quick lazy check for valid OPML
    if (!txt || !txt.includes('<opml') || !txt.includes('<outline ')) {
      toast.error(strings.MessageTaskOpmlParseFastFail)
      setBusy(false)
      return
    }
    parseOpml(txt)
      .then((data) => {
        if (!data.feeds?.length) {
          toast.error(strings.MessageTaskOpmlParseNoneFound)
        } else {
          setOpmlFeeds(data.feeds || [])
          setShowOPMLFeedsModal(true)
        }
      })
      .catch((error: unknown) => {
        console.error('Failed', error)
        toast.error(strings.MessageTaskOpmlParseFailed)
      })
      .finally(() => setBusy(false))
  }

  const openFeed = async (rssFeed: string, podcast: ItunesPodcast | null) => {
    setBusy(true)
    const payload = await getPodcastFeed(rssFeed).catch((error: unknown) => {
      console.error('Failed to get feed', error)
      toast.error(strings.ToastPodcastGetFeedFailed)
      return null
    })
    setBusy(false)
    if (!payload) return
    setSelectedPodcastFeed(payload.podcast)
    setSelectedPodcast(podcast)
    setShowNewPodcastModal(true)
  }

  const submitSearch = async (term: string) => {
    setBusy(true)
    setTermSearched('')
    let found = await searchPodcasts(term, librarySettings?.podcastSearchRegion || 'us').catch((error: unknown) => {
      console.error('Search request failed', error)
      return [] as ItunesPodcast[]
    })
    // Filter out podcasts without an RSS feed
    found = found.filter((r) => r.feedUrl)
    found = found.map((result) => {
      // Legacy compares the stored itunesId (a string) to the iTunes id (a number) with `===`, so only the title matches (ledger row).
      const podcast = existentPodcasts.find((p) => p.itunesId === (result.id as unknown) || p.title === result.title.toLowerCase())
      return podcast ? { ...result, alreadyInLibrary: true, existentId: podcast.id } : result
    })
    setResults(found)
    setTermSearched(term)
    setBusy(false)
  }

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!searchInput) return
    if (searchInput.startsWith('http:') || searchInput.startsWith('https:')) {
      setTermSearched('')
      setResults([])
      void openFeed(searchInput, null)
    } else {
      void submitSearch(searchInput)
    }
  }

  const selectPodcast = (podcast: ItunesPodcast) => {
    if (podcast.existentId) return void navigate({ to: '/item/$id', params: { id: podcast.existentId } })
    if (!podcast.feedUrl) return void toast.error(strings.MessageNoPodcastFeed)
    void openFeed(podcast.feedUrl, podcast)
  }

  return (
    <div className={`page ${streaming ? 'streaming' : ''}`}>
      <BookShelfToolbar page="podcast-search" />

      <div id="bookshelf" className="w-full overflow-y-auto px-2 py-6 sm:px-4 md:p-12 relative">
        <div className="w-full max-w-4xl mx-auto flex">
          <form onSubmit={submit} className="flex grow">
            <TextInput value={searchInput} onChange={setSearchInput} type="search" disabled={processing} placeholder={strings.MessagePodcastSearchField} className="grow mr-2 text-sm md:text-base" />
            <Btn type="submit" disabled={processing} className="hidden md:block">
              {strings.ButtonSubmit}
            </Btn>
            <Btn type="submit" disabled={processing} className="block md:hidden" small>
              {strings.ButtonSubmit}
            </Btn>
          </form>
          <FileInput ref={fileInput} accept=".opml, .txt" className="ml-2" onChange={(file) => void opmlFileUpload(file)}>
            {strings.ButtonUploadOPMLFile}
          </FileInput>
        </div>
        <div className="w-full max-w-3xl mx-auto py-4">
          {termSearched && !results.length && !processing && <p className="text-center text-xl">{strings.MessageNoPodcastsFound}</p>}
          {results.map((podcast) => (
            <div key={podcast.id} className="flex p-1 hover:bg-primary/25 cursor-pointer" onClick={() => selectPodcast(podcast)}>
              <div className="w-20 min-w-20 h-20 md:w-24 md:min-w-24 md:h-24 bg-primary">{podcast.cover && <img src={podcast.cover} alt="" className="h-full w-full" />}</div>
              <div className="grow pl-4 max-w-2xl">
                <div className="flex items-center">
                  <a href={podcast.pageUrl} className="text-base md:text-lg text-gray-200 hover:underline" target="_blank" rel="noopener" onClick={(e) => e.stopPropagation()}>
                    {podcast.title}
                  </a>
                  {podcast.explicit && <ExplicitIndicator />}
                  {podcast.alreadyInLibrary && <AlreadyInLibraryIndicator />}
                </div>
                <p className="text-sm md:text-base text-gray-300 whitespace-nowrap truncate">{getString('LabelByAuthor', [podcast.artistName])}</p>
                <p className="text-xs text-gray-400 leading-5">{podcast.genres.join(', ')}</p>
                <p className="text-xs text-gray-400 leading-5">
                  {podcast.trackCount} {strings.HeaderEpisodes}
                </p>
              </div>
            </div>
          ))}
        </div>

        <div className="absolute top-0 left-0 w-full h-full flex items-center justify-center bg-black/25 z-40" style={processing ? undefined : { display: 'none' }}>
          <LoadingIndicator />
        </div>
      </div>

      <NewModal open={showNewPodcastModal} onOpenChange={setShowNewPodcastModal} podcastData={selectedPodcast} podcastFeedData={selectedPodcastFeed} />
      <OpmlFeedsModal open={showOPMLFeedsModal} onOpenChange={setShowOPMLFeedsModal} feeds={opmlFeeds} />
    </div>
  )
}
