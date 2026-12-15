import { Link, useParams } from '@tanstack/react-router'
import { Fragment, useEffect, useRef, useState } from 'react'
import { useBookCoverAspectRatio } from '@/api/libraries'
import { updateEpisodeProgress, useRecentEpisodes } from '@/api/podcasts'
import { api, apiErrorText } from '@/lib/http'
import type { LibraryItem } from '@/api/types/library-item'
import type { RecentEpisode } from '@/api/types/podcasts'
import { BookShelfToolbar } from '@/components/app/BookShelfToolbar'
import { PreviewCover } from '@/components/covers/PreviewCover'
import { IconBtn } from '@/components/ui/IconBtn'
import { ReadIconBtn } from '@/components/ui/ReadIconBtn'
import { Tooltip } from '@/components/ui/Tooltip'
import { ExplicitIndicator } from '@/components/widgets/ExplicitIndicator'
import { PodcastTypeIndicator } from '@/components/widgets/PodcastTypeIndicator'
import { bus } from '@/lib/bus'
import { getLibraryItemCoverSrcById } from '@/lib/covers'
import { dateDistanceFromNow, elapsedPretty, formatDate } from '@/lib/format'
import { getString, useStrings } from '@/lib/i18n'
import { getMediaProgress } from '@/lib/permissions'
import { toast } from '@/lib/toast'
import { isStreamingFromDifferentLibrary, usePlayerStore, type QueueItem } from '@/stores/player'
import { useLibraryStore } from '@/stores/library'
import { useSession } from '@/stores/session'
import { useUiStore } from '@/stores/ui'

/** Legacy queue item for an episode (`playClick` / `queueBtnClick`). */
function toQueueItem(episode: RecentEpisode, dateFormat: string): QueueItem {
  return {
    libraryItemId: episode.libraryItemId,
    libraryId: episode.libraryId,
    episodeId: episode.id,
    title: episode.title,
    subtitle: episode.podcast.metadata.title ?? '',
    caption: episode.publishedAt ? getString('LabelPublishedDate', [formatDate(episode.publishedAt, dateFormat)]) : getString('LabelUnknownPublishDate'),
    duration: episode.duration || null,
    coverPath: episode.podcast.coverPath || null
  }
}

/** Legacy `pages/library/_library/podcast/latest.vue`: the newest episodes of the podcast library. */
export function Page() {
  const strings = useStrings()
  const { library: libraryId } = useParams({ from: '/_authed/library/$library/podcast/latest' })
  const { data, isFetching, isError } = useRecentEpisodes(libraryId)
  const user = useSession((s) => s.user)
  const dateFormat = useSession((s) => s.serverSettings?.dateFormat ?? 'MM/dd/yyyy')
  const bookCoverAspectRatio = useBookCoverAspectRatio()
  const streamLibraryItemId = usePlayerStore((s) => s.streamLibraryItem?.id ?? null)
  const episodeIdStreaming = usePlayerStore((s) => s.streamEpisodeId)
  const streamIsPlaying = usePlayerStore((s) => s.isPlaying)
  const queueItems = usePlayerStore((s) => s.queueItems)
  const currentLibraryId = useLibraryStore((s) => s.currentLibraryId)
  const streamingFromDifferentLibrary = usePlayerStore((s) => isStreamingFromDifferentLibrary(s, currentLibraryId))
  const [episodesProcessingMap, setEpisodesProcessingMap] = useState<Record<string, boolean>>({})
  const openingItem = useRef(false)

  useEffect(() => {
    if (isError) toast.error(strings.ToastFailedToLoadData)
  }, [isError])

  const recentEpisodes = data?.episodes ?? []
  const episodesMapped = recentEpisodes.map((ep) => ({ ...ep, progress: getMediaProgress(user, ep.libraryItemId, ep.id) }))
  const playerQueueEpisodeIdMap = new Set(queueItems.filter((i) => i.episodeId).map((i) => i.episodeId))
  type MappedEpisode = (typeof episodesMapped)[number]

  const toggleEpisodeFinished = (episode: MappedEpisode, confirmed = false) => {
    if (episodesProcessingMap[episode.id]) return console.warn('Episode is already processing')
    const isFinished = !!episode.progress?.isFinished
    const itemProgressPercent = episode.progress?.progress || 0
    if (!isFinished && itemProgressPercent > 0 && !confirmed) {
      useUiStore.getState().showConfirm({
        message: getString('MessageConfirmMarkItemFinished', [episode.title]),
        callback: (ok) => ok && toggleEpisodeFinished(episode, true),
        type: 'yesNo'
      })
      return
    }
    const updatePayload = { isFinished: !isFinished }
    setEpisodesProcessingMap((m) => ({ ...m, [episode.id]: true }))
    updateEpisodeProgress(episode.libraryItemId, episode.id, updatePayload)
      .catch((error: unknown) => {
        console.error('Failed to update progress', error)
        toast.error(updatePayload.isFinished ? strings.ToastItemMarkedAsFinishedFailed : strings.ToastItemMarkedAsNotFinishedFailed)
      })
      .finally(() => setEpisodesProcessingMap((m) => ({ ...m, [episode.id]: false })))
  }

  const clickAddToPlaylist = (episode: MappedEpisode) => {
    // Makeshift libraryItem
    const libraryItem = { id: episode.libraryItemId, media: episode.podcast } as unknown as LibraryItem
    useUiStore.getState().openGlobalModal({ kind: 'playlists', items: [{ libraryItem, episode }] })
  }

  const clickEpisode = async (episode: MappedEpisode) => {
    if (openingItem.current) return
    openingItem.current = true
    const fullLibraryItem = await api.get<LibraryItem>(`/api/items/${encodeURIComponent(episode.libraryItemId)}`).catch((error: unknown) => {
      toast.error(apiErrorText(error) || 'Failed to get library item')
      return null
    })
    openingItem.current = false
    if (!fullLibraryItem) return
    useUiStore.getState().openGlobalModal({ kind: 'viewEpisode', libraryItem: fullLibraryItem, episode })
  }

  const getButtonText = (episode: MappedEpisode) => {
    if (episodeIdStreaming === episode.id) return streamIsPlaying ? 'Streaming' : 'Play'
    if (!episode.progress) return elapsedPretty(episode.duration ?? 0)
    if (episode.progress.isFinished) return 'Finished'
    const duration = episode.progress.duration || episode.duration || 0
    const remaining = Math.floor(duration - episode.progress.currentTime)
    return `${elapsedPretty(remaining)} left`
  }

  const playClick = (episodeToPlay: MappedEpisode) => {
    if (episodeToPlay.id === episodeIdStreaming && streamIsPlaying) return bus.emit('pause-item', { libraryItemId: episodeToPlay.libraryItemId, episodeId: episodeToPlay.id })

    // Queue up more recent items
    const queue: QueueItem[] = []
    const episodeIndex = episodesMapped.findIndex((e) => e.id === episodeToPlay.id)
    for (let i = episodeIndex; i >= 0; i--) {
      const episode = episodesMapped[i]
      // Legacy reads `episode.isFinished`, which recent episodes do not have, so finished episodes are queued too (ledger row).
      if (!episode.progress || !(episode as { isFinished?: boolean }).isFinished) queue.push(toQueueItem(episode, dateFormat))
    }
    bus.emit('play-item', { libraryItemId: episodeToPlay.libraryItemId, episodeId: episodeToPlay.id, queueItems: queue })
  }

  const queueBtnClick = (episode: MappedEpisode) => {
    const player = usePlayerStore.getState()
    if (playerQueueEpisodeIdMap.has(episode.id)) player.removeItemFromQueue({ libraryItemId: episode.libraryItemId, episodeId: episode.id })
    else player.addItemToQueue(toQueueItem(episode, dateFormat))
  }

  return (
    <div className={`page ${streamLibraryItemId ? 'streaming' : ''}`}>
      <BookShelfToolbar page="recent-episodes" />

      <div id="bookshelf" className="w-full overflow-y-auto px-2 py-6 sm:px-4 md:p-12 relative">
        <div className="w-full max-w-3xl mx-auto py-4">
          <p className="text-xl mb-2 font-semibold px-4 md:px-0">{strings.HeaderLatestEpisodes}</p>
          {!recentEpisodes.length && !isFetching && <p className="text-center text-xl">{strings.MessageNoEpisodes}</p>}
          {episodesMapped.map((episode, index) => (
            <Fragment key={episode.id}>
              <div className="flex py-5 cursor-pointer relative" onClick={(e) => (e.stopPropagation(), void clickEpisode(episode))}>
                <div className="hidden md:block">
                  <PreviewCover src={getLibraryItemCoverSrcById(episode.libraryItemId, episode.updatedAt)} width={96} bookCoverAspectRatio={bookCoverAspectRatio} showResolution={false} />
                </div>
                <div className="grow pl-4 max-w-2xl">
                  {/* mobile */}
                  <div className="flex md:hidden mb-2">
                    <div className="md:hidden">
                      <PreviewCover src={getLibraryItemCoverSrcById(episode.libraryItemId, episode.updatedAt)} width={48} bookCoverAspectRatio={bookCoverAspectRatio} showResolution={false} />
                    </div>
                    <div className="grow px-2">
                      <div className="flex items-center">
                        <div className="flex" onClick={(e) => e.stopPropagation()}>
                          <Link to="/item/$id" params={{ id: episode.libraryItemId }} className="text-sm text-gray-200 hover:underline">
                            {episode.podcast.metadata.title}
                          </Link>
                        </div>
                        {episode.podcast.metadata.explicit && <ExplicitIndicator />}
                      </div>
                      <p className="text-xs text-gray-300 mb-1">{dateDistanceFromNow(episode.publishedAt)}</p>
                    </div>
                  </div>
                  {/* desktop */}
                  <div className="hidden md:block">
                    <div className="flex items-center">
                      <div className="flex" onClick={(e) => e.stopPropagation()}>
                        <Link to="/item/$id" params={{ id: episode.libraryItemId }} className="text-sm text-gray-200 hover:underline">
                          {episode.podcast.metadata.title}
                        </Link>
                      </div>
                      {episode.podcast.metadata.explicit && <ExplicitIndicator />}
                    </div>
                    <p className="text-xs text-gray-300 mb-1">{dateDistanceFromNow(episode.publishedAt)}</p>
                  </div>

                  <div className="flex items-center font-semibold text-gray-200">
                    {(episode.season || episode.episode) && <div>#</div>}
                    {episode.season && <div>{episode.season}x</div>}
                    {episode.episode && <div>{episode.episode}</div>}
                  </div>

                  <div dir="auto" className="flex items-center mb-2">
                    <div className="font-semibold text-sm md:text-base">{episode.title}</div>
                    <PodcastTypeIndicator type={episode.episodeType ?? undefined} />
                  </div>

                  {/* Show notes are HTML from the server (sanitized there on write, legacy `htmlSanitizer`); rendered like legacy `v-html`. */}
                  <p dir="auto" className="text-sm text-gray-200 mb-4 line-clamp-4" dangerouslySetInnerHTML={{ __html: episode.subtitle || episode.description || '' }} />

                  <div className="flex items-center">
                    <button className={`h-8 px-4 border border-white/20 hover:bg-white/10 rounded-full flex items-center justify-center cursor-pointer focus:outline-hidden ${episode.progress?.isFinished ? 'text-white/40' : ''}`} onClick={(e) => (e.stopPropagation(), playClick(episode))}>
                      {episodeIdStreaming === episode.id ? <span className={`material-symbols text-2xl ${streamIsPlaying ? '' : 'text-success'}`}>{streamIsPlaying ? 'pause' : 'play_arrow'}</span> : <span className="material-symbols fill text-2xl text-success">play_arrow</span>}
                      <p className="pl-2 pr-1 text-sm font-semibold">{getButtonText(episode)}</p>
                    </button>

                    {streamLibraryItemId && !streamingFromDifferentLibrary && (
                      <Tooltip html text={playerQueueEpisodeIdMap.has(episode.id) ? strings.MessageRemoveFromPlayerQueue : strings.MessageAddToPlayerQueue} className={playerQueueEpisodeIdMap.has(episode.id) ? 'text-success' : ''} direction="top">
                        <IconBtn icon={playerQueueEpisodeIdMap.has(episode.id) ? 'playlist_add_check' : 'playlist_play'} borderless onClick={() => queueBtnClick(episode)} />
                      </Tooltip>
                    )}

                    <Tooltip html text={episode.progress?.isFinished ? strings.MessageMarkAsNotFinished : strings.MessageMarkAsFinished} direction="top">
                      <ReadIconBtn disabled={episodesProcessingMap[episode.id]} isRead={!!episode.progress?.isFinished} borderless className="mx-1 mt-0.5" onClick={() => toggleEpisodeFinished(episode)} />
                    </Tooltip>

                    <Tooltip html text={strings.LabelYourPlaylists} direction="top">
                      <IconBtn icon="playlist_add" borderless onClick={() => clickAddToPlaylist(episode)} />
                    </Tooltip>
                  </div>
                </div>

                {episode.progress && <div className="absolute bottom-0 left-0 h-0.5 pointer-events-none bg-warning" style={{ width: episode.progress.progress * 100 + '%' }} />}
              </div>
              {/* Legacy compares the index with the length, so every row (the last one too) gets a divider. */}
              {index !== recentEpisodes.length && <div className="w-full h-px bg-white/10" />}
            </Fragment>
          ))}
        </div>
      </div>
    </div>
  )
}
