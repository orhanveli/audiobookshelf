import { apiErrorText } from '@/lib/http'
import { useEffect, useMemo, useRef, useState } from 'react'
import { downloadEpisodes } from '@/api/podcasts'
import type { LibraryItem } from '@/api/types/library-item'
import type { PodcastFeedEpisode } from '@/api/types/misc'
import { bytesPretty, dateDistanceFromNow, elapsedPretty } from '@/lib/format'
import { getString, useStrings } from '@/lib/i18n'
import { toast } from '@/lib/toast'
import { Btn } from '../../ui/Btn'
import { Checkbox } from '../../ui/Checkbox'
import { TextInput } from '../../ui/TextInput'
import { PodcastTypeIndicator } from '../../widgets/PodcastTypeIndicator'
import { Modal } from '../Modal'

export interface EpisodeFeedProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  libraryItem: LibraryItem
  episodes: PodcastFeedEpisode[]
  downloadQueue: unknown[]
  episodesDownloading: unknown[]
}

type CleanedEpisode = PodcastFeedEpisode & { cleanUrl: string }

// Legacy compares `publishedAt` with `<` / `>` as is (a missing one compares false either way).
const before = (a: CleanedEpisode, b: CleanedEpisode) => (a.publishedAt as number) < (b.publishedAt as number)
const after = (a: CleanedEpisode, b: CleanedEpisode) => (a.publishedAt as number) > (b.publishedAt as number)

/**
 * Legacy `getCleanEpisodeUrl`: drops every query parameter but `id`, since some feeds (e.g. patreon) put changing
 * timestamps in the episode URL (abs issues #1896, #2207). Ported as is: a kept `id` is appended to the whole URL,
 * query included (ledger row).
 */
export function getCleanEpisodeUrl(url: string): string {
  const queryString = url.split('?')[1]
  if (!queryString) return url
  const searchParams = new URLSearchParams(queryString)
  for (const p of Array.from(searchParams.keys())) {
    if (p !== 'id') searchParams.delete(p)
  }
  if (!searchParams.toString()) return url
  return `${url}?${searchParams.toString()}`
}

/** A queued or running download as the props carry it (`PodcastEpisodeDownload`; typed `unknown` by the frozen props). */
function downloadRef(d: unknown): { guid: string | null; url: string } {
  const o = (d ?? {}) as { guid?: unknown; url?: unknown }
  return { guid: typeof o.guid === 'string' ? o.guid : null, url: typeof o.url === 'string' ? o.url : '' }
}

/** Legacy `components/modals/podcast/EpisodeFeed.vue`: pick episodes of the podcast's RSS feed to download. */
export function EpisodeFeed({ open, onOpenChange, libraryItem, episodes, downloadQueue, episodesDownloading }: EpisodeFeedProps) {
  const strings = useStrings()
  const [processing, setProcessing] = useState(false)
  const [episodesCleaned, setEpisodesCleaned] = useState<CleanedEpisode[]>([])
  const [selectedEpisodes, setSelectedEpisodes] = useState<Record<string, boolean>>({})
  const [selectAll, setSelectAll] = useState(false)
  const [search, setSearch] = useState('')
  const [searchText, setSearchText] = useState('')
  const [sortDescending, setSortDescending] = useState(true)
  const searchTimeout = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  const itemEpisodes = libraryItem.mediaType === 'podcast' ? libraryItem.media.episodes || [] : []
  // Legacy `updateDownloadedEpisodeMaps`.
  const { guidMap, urlMap } = useMemo(() => {
    const guidMap = new Set<string>()
    const urlMap = new Set<string>()
    for (const episode of itemEpisodes) {
      if (episode.guid) guidMap.add(episode.guid)
      if (episode.enclosure?.url) urlMap.add(getCleanEpisodeUrl(episode.enclosure.url))
    }
    return { guidMap, urlMap }
  }, [itemEpisodes])

  const getIsEpisodeDownloaded = (episode: CleanedEpisode) => (!!episode.guid && guidMap.has(episode.guid)) || urlMap.has(episode.cleanUrl)
  const getIsEpisodeDownloadingOrQueued = (episode: CleanedEpisode) => {
    const episodesToCheck = [...episodesDownloading, ...downloadQueue].map(downloadRef)
    if (episode.guid) return episodesToCheck.some((download) => download.guid === episode.guid)
    return episodesToCheck.some((download) => getCleanEpisodeUrl(download.url) === episode.cleanUrl)
  }
  // Legacy kept the statuses on each episode and refreshed them when `episodes`, `episodesDownloading` or `downloadQueue` changed.
  const withStatus = episodesCleaned.map((ep) => ({ ...ep, isDownloading: getIsEpisodeDownloadingOrQueued(ep), isDownloaded: getIsEpisodeDownloaded(ep) }))

  const latest = useRef({ withStatus, selectedEpisodes })
  latest.current = { withStatus, selectedEpisodes }

  // Legacy `init`, on every open.
  useEffect(() => {
    if (!open) return
    const cleaned = episodes.filter((ep) => ep.enclosure?.url).map((ep) => ({ ...ep, cleanUrl: getCleanEpisodeUrl(ep.enclosure.url) }))
    cleaned.sort((a, b) => (before(a, b) ? 1 : -1))
    setEpisodesCleaned(cleaned)
    setSelectAll(false)
    setSelectedEpisodes({})
  }, [open, episodes])

  useEffect(() => () => clearTimeout(searchTimeout.current), [])

  const episodesList = withStatus.filter((episode) => {
    if (!searchText) return true
    return episode.title?.toLowerCase().includes(searchText) || episode.subtitle?.toLowerCase().includes(searchText)
  })
  const allDownloaded = !withStatus.some((episode) => !episode.isDownloaded)
  const episodesSelected = Object.keys(selectedEpisodes).filter((key) => !!selectedEpisodes[key])
  const title = libraryItem.media.metadata.title || 'Unknown'

  let buttonText: string
  if (!episodesSelected.length) buttonText = strings.LabelNoEpisodesSelected
  else if (episodesSelected.length === 1) buttonText = `${strings.LabelDownload} ${strings.LabelEpisode.toLowerCase()}`
  else buttonText = getString('LabelDownloadNEpisodes', [episodesSelected.length])

  const selectAllLabel = episodesList.length === withStatus.length ? strings.LabelSelectAllEpisodes : getString('LabelSelectEpisodesShowing', [episodesList.filter((ep) => !ep.isDownloaded).length])

  // Legacy `checkSetIsSelectedAll`.
  const isAllSelected = (list: typeof episodesList, selected: Record<string, boolean>) => !list.some((ep) => !ep.isDownloaded && !ep.isDownloading && !selected[ep.cleanUrl])

  const toggleSort = () => {
    const desc = !sortDescending
    setSortDescending(desc)
    setEpisodesCleaned((list) => list.toSorted((a, b) => (desc ? (before(a, b) ? 1 : -1) : after(a, b) ? 1 : -1)))
    setSelectedEpisodes({})
    setSelectAll(false)
  }

  const inputUpdate = (value: string) => {
    setSearch(value)
    clearTimeout(searchTimeout.current)
    searchTimeout.current = setTimeout(() => {
      const text = value.trim() ? value.toLowerCase().trim() : ''
      setSearchText(text)
      // Read when the timer fires, like legacy read `this`.
      const { withStatus, selectedEpisodes } = latest.current
      const list = withStatus.filter((ep) => !text || ep.title?.toLowerCase().includes(text) || ep.subtitle?.toLowerCase().includes(text))
      setSelectAll(isAllSelected(list, selectedEpisodes))
    }, 500)
  }

  const toggleSelectAll = (val: boolean) => {
    setSelectAll(val)
    const next = { ...selectedEpisodes }
    for (const episode of episodesList) next[episode.cleanUrl] = episode.isDownloaded || episode.isDownloading ? false : val
    setSelectedEpisodes(next)
  }

  const toggleSelectEpisode = (episode: (typeof withStatus)[number]) => {
    if (episode.isDownloaded || episode.isDownloading) return
    const next = { ...selectedEpisodes, [episode.cleanUrl]: !selectedEpisodes[episode.cleanUrl] }
    setSelectedEpisodes(next)
    setSelectAll(isAllSelected(episodesList, next))
  }

  const submit = () => {
    const episodesToDownload = episodesSelected.map((cleanUrl) => withStatus.find((ep) => ep.cleanUrl == cleanUrl))
    const payloadSize = JSON.stringify(episodesToDownload).length
    const sizeInMb = payloadSize / 1024 / 1024
    const sizeInMbPretty = sizeInMb.toFixed(2) + 'MB'
    if (sizeInMb > 9.99) return void toast.error(`Request is too large (${sizeInMbPretty}) should be < 10Mb`)

    setProcessing(true)
    downloadEpisodes(libraryItem.id, episodesToDownload)
      .then(() => {
        setProcessing(false)
        toast.success('Started downloading episodes')
        onOpenChange(false)
      })
      .catch((error: unknown) => {
        console.error('Failed to download episodes', error)
        setProcessing(false)
        toast.error(apiErrorText(error) || 'Failed to download episodes')
        setSelectedEpisodes({})
        setSelectAll(false)
      })
  }

  const rowClass = (episode: (typeof withStatus)[number], index: number) => {
    if (episode.isDownloaded || episode.isDownloading) return 'bg-primary/40'
    if (selectedEpisodes[episode.cleanUrl]) return 'cursor-pointer bg-success/10'
    return index % 2 == 0 ? 'cursor-pointer bg-primary/25 hover:bg-primary/40' : 'cursor-pointer bg-primary/5 hover:bg-primary/25'
  }

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      name="podcast-episodes-modal"
      title={title}
      width={1200}
      height="unset"
      processing={processing}
      outerContent={
        <div className="absolute top-0 left-0 p-5 w-2/3 overflow-hidden">
          <p className="text-3xl text-white truncate">{title}</p>
        </div>
      }
    >
      <div className="p-4 w-full text-sm py-2 rounded-lg bg-bg shadow-lg border border-black-300 relative overflow-hidden" style={{ minHeight: '400px', maxHeight: '80vh' }}>
        {episodesCleaned.length > 0 && (
          <div className="w-full py-3 mx-auto flex">
            <form onSubmit={(e) => (e.preventDefault(), submit())} className="flex grow">
              <TextInput value={search} onChange={inputUpdate} type="search" placeholder={strings.PlaceholderSearchEpisode} className="grow mr-2 text-sm md:text-base" />
            </form>
            <Btn paddingX={4} onClick={toggleSort}>
              <span className="pr-4">{strings.LabelSortPubDate}</span>
              <span className="text-yellow-400 absolute inset-y-0 right-0 flex items-center pr-2">
                <span className="material-symbols text-xl" aria-label={sortDescending ? strings.LabelSortDescending : strings.LabelSortAscending}>
                  {sortDescending ? 'expand_more' : 'expand_less'}
                </span>
              </span>
            </Btn>
          </div>
        )}
        <div className="w-full overflow-x-hidden overflow-y-auto" style={{ maxHeight: 'calc(80vh - 200px)' }}>
          {episodesList.map((episode, index) => (
            <div key={index} className={`relative ${rowClass(episode, index)}`} onClick={() => toggleSelectEpisode(episode)}>
              <div className="absolute top-0 left-0 h-full flex items-center p-2">
                {episode.isDownloaded ? (
                  <span className="material-symbols text-success text-xl">download_done</span>
                ) : episode.isDownloading ? (
                  <span className="material-symbols text-warning text-xl">download</span>
                ) : (
                  // The row click toggles it; the checkbox's own click must not toggle twice.
                  <div onClick={(e) => e.stopPropagation()}>
                    <Checkbox value={!!selectedEpisodes[episode.cleanUrl]} onChange={() => toggleSelectEpisode(episode)} small checkboxBg="primary" borderColor="gray-600" />
                  </div>
                )}
              </div>
              <div className="px-8 py-2">
                <div className="flex items-center font-semibold text-gray-200">
                  {(episode.season || episode.episode) && <div>#</div>}
                  {episode.season && <div>{episode.season}x</div>}
                  {episode.episode && <div>{episode.episode}</div>}
                </div>
                <div className="flex items-center mb-1">
                  <div className="break-words" data-testid="feed-episode-title">
                    {episode.title}
                  </div>
                  <PodcastTypeIndicator type={episode.episodeType} />
                </div>
                {episode.subtitle && <p className="mb-1 text-sm text-gray-300 line-clamp-2">{episode.subtitle}</p>}
                <div className="flex items-center space-x-2">
                  <p className="text-xs text-gray-300 w-40">Published {episode.publishedAt ? dateDistanceFromNow(episode.publishedAt) : 'Unknown'}</p>
                  {!!episode.durationSeconds && !isNaN(episode.durationSeconds) && (
                    <p className="text-xs text-gray-300 min-w-28">
                      {strings.LabelDuration}: {elapsedPretty(episode.durationSeconds)}
                    </p>
                  )}
                  {!!episode.enclosure?.length && !isNaN(Number(episode.enclosure.length)) && Number(episode.enclosure.length) > 0 && (
                    <p className="text-xs text-gray-300">
                      {strings.LabelSize}: {bytesPretty(Number(episode.enclosure.length))}
                    </p>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>
        <div className="flex justify-end pt-4">
          {!allDownloaded && <Checkbox value={selectAll} onChange={toggleSelectAll} label={selectAllLabel} small checkboxBg="primary" borderColor="gray-600" className="mx-8" />}
          {!allDownloaded ? (
            <Btn disabled={!episodesSelected.length} onClick={submit}>
              {buttonText}
            </Btn>
          ) : (
            <p className="text-success text-base px-2 py-4">{strings.LabelAllEpisodesDownloaded}</p>
          )}
        </div>
      </div>
    </Modal>
  )
}
