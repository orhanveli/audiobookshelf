import { Link, useParams } from '@tanstack/react-router'
import { useEffect, useRef, useState } from 'react'
import { useBookCoverAspectRatio } from '@/api/libraries'
import { getEpisodeDownloads } from '@/api/podcasts'
import type { PodcastEpisodeDownload } from '@/api/types/misc'
import { BookShelfToolbar } from '@/components/app/BookShelfToolbar'
import { PreviewCover } from '@/components/covers/PreviewCover'
import { DownloadQueueTable } from '@/components/tables/podcast/DownloadQueueTable'
import { ExplicitIndicator } from '@/components/widgets/ExplicitIndicator'
import { PodcastTypeIndicator } from '@/components/widgets/PodcastTypeIndicator'
import { getLibraryItemCoverSrcById } from '@/lib/covers'
import { dateDistanceFromNow } from '@/lib/format'
import { useStrings } from '@/lib/i18n'
import { useSocketEvent } from '@/lib/socket'
import { toast } from '@/lib/toast'
import { usePlayerStore } from '@/stores/player'

/** Legacy `pages/library/_library/podcast/download-queue.vue`: the running download and the queue, kept current by socket events. */
export function Page() {
  const strings = useStrings()
  const { library: libraryId } = useParams({ from: '/_authed/library/$library/podcast/download-queue' })
  const streaming = usePlayerStore((s) => !!s.streamLibraryItem)
  const bookCoverAspectRatio = useBookCoverAspectRatio()
  const [episodesDownloading, setEpisodesDownloading] = useState<PodcastEpisodeDownload[]>([])
  const [episodeDownloadsQueued, setEpisodeDownloadsQueued] = useState<PodcastEpisodeDownload[]>([])
  // Legacy attached the socket listeners only after the first load ("to prevent event race conditions").
  const listening = useRef(false)

  useEffect(() => {
    let cancelled = false
    listening.current = false
    getEpisodeDownloads(libraryId)
      .catch((error: unknown) => {
        console.error('Failed to get download queue', error)
        toast.error(strings.ToastFailedToLoadData)
        return null
      })
      .then((queuePayload) => {
        if (cancelled) return
        setEpisodeDownloadsQueued(queuePayload?.queue || [])
        setEpisodesDownloading(queuePayload?.currentDownload ? [queuePayload.currentDownload] : [])
        listening.current = true
      })
    return () => {
      cancelled = true
    }
  }, [libraryId])

  useSocketEvent('episode_download_queued', (episodeDownload) => {
    if (!listening.current || episodeDownload.libraryId !== libraryId) return
    setEpisodeDownloadsQueued((q) => [...q, episodeDownload])
  })
  useSocketEvent('episode_download_started', (episodeDownload) => {
    if (!listening.current || episodeDownload.libraryId !== libraryId) return
    setEpisodeDownloadsQueued((q) => q.filter((d) => d.id !== episodeDownload.id))
    setEpisodesDownloading((d) => [...d, episodeDownload])
  })
  useSocketEvent('episode_download_finished', (episodeDownload) => {
    if (!listening.current || episodeDownload.libraryId !== libraryId) return
    setEpisodeDownloadsQueued((q) => q.filter((d) => d.id !== episodeDownload.id))
    setEpisodesDownloading((list) => list.filter((d) => d.id !== episodeDownload.id))
  })

  return (
    <div className={`page ${streaming ? 'streaming' : ''}`}>
      <BookShelfToolbar page="podcast-search" />

      <div id="bookshelf" className="w-full overflow-y-auto px-2 py-6 sm:px-4 md:p-12 relative">
        <div className="w-full max-w-5xl mx-auto py-4">
          <p className="text-xl mb-2 font-semibold px-4 md:px-0">{strings.HeaderCurrentDownloads}</p>
          {!episodesDownloading.length && <p className="text-lg py-4">{strings.MessageNoDownloadsInProgress}</p>}
          {episodesDownloading.map((episode) => (
            <div key={episode.id} className="flex py-5 relative">
              <div className="hidden md:block">
                <PreviewCover src={getLibraryItemCoverSrcById(episode.libraryItemId)} width={96} bookCoverAspectRatio={bookCoverAspectRatio} showResolution={false} />
              </div>
              <div className="grow pl-4 max-w-2xl">
                {/* mobile */}
                <div className="flex md:hidden mb-2">
                  <div className="md:hidden">
                    <PreviewCover src={getLibraryItemCoverSrcById(episode.libraryItemId)} width={48} bookCoverAspectRatio={bookCoverAspectRatio} showResolution={false} />
                  </div>
                  <div className="grow px-2">
                    <div className="flex items-center">
                      <Link to="/item/$id" params={{ id: episode.libraryItemId }} className="text-sm text-gray-200 hover:underline">
                        {episode.podcastTitle}
                      </Link>
                      {episode.podcastExplicit && <ExplicitIndicator />}
                    </div>
                    <p className="text-xs text-gray-300 mb-1">{dateDistanceFromNow(episode.publishedAt)}</p>
                  </div>
                </div>
                {/* desktop */}
                <div className="hidden md:block">
                  <div className="flex items-center">
                    <Link to="/item/$id" params={{ id: episode.libraryItemId }} className="text-sm text-gray-200 hover:underline">
                      {episode.podcastTitle}
                    </Link>
                    {episode.podcastExplicit && <ExplicitIndicator />}
                  </div>
                  <p className="text-xs text-gray-300 mb-1">{dateDistanceFromNow(episode.publishedAt)}</p>
                </div>

                <div className="flex items-center font-semibold text-gray-200">
                  {(episode.season || episode.episode) && <div>#</div>}
                  {episode.season && <div>{episode.season}x</div>}
                  {episode.episode && <div>{episode.episode}</div>}
                </div>

                <div className="flex items-center mb-2">
                  <span className="font-semibold text-sm md:text-base">{episode.episodeDisplayTitle}</span>
                  <PodcastTypeIndicator type={episode.episodeType} />
                </div>

                {/* Legacy showed `episode.subtitle`, which a download never has: always empty. */}
                <p className="text-sm text-gray-200 mb-4" />
              </div>
            </div>
          ))}

          {episodeDownloadsQueued.length > 0 && <DownloadQueueTable queue={episodeDownloadsQueued} />}
        </div>
      </div>
    </div>
  )
}
