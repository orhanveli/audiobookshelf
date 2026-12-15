import { useState } from 'react'
import type { PodcastEpisode } from '@/api/types/library-item'
import { bus } from '@/lib/bus'
import { cn } from '@/lib/cn'
import { elapsedPretty, formatDate } from '@/lib/format'
import { api } from '@/lib/http'
import { supplant, useStrings } from '@/lib/i18n'
import { getMediaProgress, userCan } from '@/lib/permissions'
import { toast } from '@/lib/toast'
import { isMediaQueued, isMediaStreaming, isStreamingFromDifferentLibrary, usePlayerStore } from '@/stores/player'
import { useLibraryStore } from '@/stores/library'
import { useSession } from '@/stores/session'
import { useUiStore } from '@/stores/ui'
import { Checkbox } from '../../ui/Checkbox'
import { IconBtn } from '../../ui/IconBtn'
import { ReadIconBtn } from '../../ui/ReadIconBtn'
import { Tooltip } from '../../ui/Tooltip'
import { PodcastTypeIndicator } from '../../widgets/PodcastTypeIndicator'

export interface LazyEpisodeRowProps {
  index: number
  libraryItemId: string
  episode: PodcastEpisode
  sortKey: string
  isSelectionMode: boolean
  isSelected: boolean
  onSelected: (e: { isSelected: boolean; episode: PodcastEpisode }) => void
  onView: (episode: PodcastEpisode) => void
  onPlay: (episode: PodcastEpisode) => void
  onAddToQueue: (episode: PodcastEpisode) => void
  onRemove: (episode: PodcastEpisode) => void
  onEdit: (episode: PodcastEpisode) => void
  onAddToPlaylist: (episode: PodcastEpisode) => void
}

/** Legacy `tables/podcast/LazyEpisodeRow.vue`: one episode with play, queue, finished, playlist, edit and remove; a checkbox selects it. */
export function LazyEpisodeRow({ index, libraryItemId, episode, sortKey, isSelectionMode, isSelected, onSelected, onView, onPlay, onAddToQueue, onRemove, onEdit, onAddToPlaylist }: LazyEpisodeRowProps) {
  const strings = useStrings()
  const user = useSession((s) => s.user)
  const dateFormat = useSession((s) => s.serverSettings?.dateFormat)
  const currentLibraryId = useLibraryStore((s) => s.currentLibraryId)
  const libraryItemIdStreaming = usePlayerStore((s) => s.streamLibraryItem?.id ?? null)
  const streamingFromDifferentLibrary = usePlayerStore((s) => isStreamingFromDifferentLibrary(s, currentLibraryId))
  const isQueued = usePlayerStore((s) => isMediaQueued(s, libraryItemId, episode.id))
  const streamIsPlaying = usePlayerStore((s) => s.isPlaying && isMediaStreaming(s, libraryItemId, episode.id))
  const [isHovering, setIsHovering] = useState(false)
  const [isProcessingReadUpdate, setIsProcessingReadUpdate] = useState(false)

  const episodeTitle = episode.title || ''
  const episodeSubtitle = episode.subtitle || episode.description || ''
  const itemProgress = getMediaProgress(user, libraryItemId, episode.id)
  const itemProgressPercent = itemProgress?.progress || 0
  const userIsFinished = !!itemProgress?.isFinished
  const timeRemaining = (() => {
    if (streamIsPlaying) return strings.ButtonPlaying
    if (!itemProgress) return elapsedPretty(episode.duration || 0)
    if (userIsFinished) return strings.LabelFinished
    const duration = itemProgress.duration || episode.duration || 0
    return supplant(strings.LabelTimeLeft, [elapsedPretty(Math.floor(duration - itemProgress.currentTime))])
  })()

  const select = (value: boolean) => onSelected({ isSelected: value, episode })

  const playClick = () => {
    if (streamIsPlaying) bus.emit('pause-item', { libraryItemId, episodeId: episode.id })
    else onPlay(episode)
  }

  const queueBtnClick = () => {
    if (isQueued) usePlayerStore.getState().removeItemFromQueue({ libraryItemId, episodeId: episode.id })
    else onAddToQueue(episode)
  }

  const toggleFinished = (confirmed = false) => {
    if (!userIsFinished && itemProgressPercent > 0 && !confirmed) {
      useUiStore.getState().showConfirm({
        message: supplant(strings.MessageConfirmMarkItemFinished, [episodeTitle]),
        callback: (ok) => {
          if (ok) toggleFinished(true)
        },
        type: 'yesNo'
      })
      return
    }
    const isFinished = !userIsFinished
    setIsProcessingReadUpdate(true)
    api
      .patch(`/api/me/progress/${libraryItemId}/${episode.id}`, { isFinished })
      .then(() => setIsProcessingReadUpdate(false))
      .catch((error: unknown) => {
        console.error('Failed', error)
        setIsProcessingReadUpdate(false)
        toast.error(isFinished ? strings.ToastItemMarkedAsFinishedFailed : strings.ToastItemMarkedAsNotFinishedFailed)
      })
  }

  const showCheckbox = isHovering || isSelected || isSelectionMode
  return (
    <div id={`lazy-episode-${index}`} className="w-full h-full cursor-pointer" onMouseOver={() => setIsHovering(true)} onMouseLeave={() => setIsHovering(false)}>
      <div className="flex" onClick={() => onView(episode)}>
        <div className="grow">
          <div dir="auto" className="flex items-center">
            <span className="text-sm font-semibold">{episodeTitle}</span>
            <PodcastTypeIndicator type={episode.episodeType || ''} />
          </div>

          <div className="h-10 flex items-center mt-1.5 mb-0.5 overflow-hidden">
            {/* Feed HTML, rendered as legacy did (v-html) */}
            <div dir="auto" className="text-sm text-gray-200 line-clamp-2" dangerouslySetInnerHTML={{ __html: episodeSubtitle }} />
          </div>

          <div className="h-8 flex items-center">
            {sortKey === 'audioFile.metadata.filename' ? (
              <p className="text-sm text-gray-300 truncate font-light">
                <strong>{strings.LabelFilename}</strong>: {episode.audioFile?.metadata.filename}
              </p>
            ) : (
              <div className="w-full inline-flex justify-between max-w-xl">
                {episode.season && <p className="text-sm text-gray-300">{supplant(strings.LabelSeasonNumber, [episode.season])}</p>}
                {episode.episode && <p className="text-sm text-gray-300">{supplant(strings.LabelEpisodeNumber, [episode.episode])}</p>}
                {(episode.chapters?.length ?? 0) > 0 && <p className="text-sm text-gray-300">{supplant(strings.LabelChapterCount, [episode.chapters.length])}</p>}
                {!!episode.publishedAt && <p className="text-sm text-gray-300">{supplant(strings.LabelPublishedDate, [formatDate(episode.publishedAt, dateFormat)])}</p>}
              </div>
            )}
          </div>

          <div className="flex items-center pt-2">
            <button
              className={cn('h-8 px-4 border border-white/20 hover:bg-white/10 rounded-full flex items-center justify-center cursor-pointer focus:outline-hidden', userIsFinished && 'text-white/40')}
              onClick={(e) => {
                e.stopPropagation()
                playClick()
              }}
            >
              <span className={cn('material-symbols fill text-2xl', !streamIsPlaying && 'text-success')} aria-hidden="true">
                {streamIsPlaying ? 'pause' : 'play_arrow'}
              </span>
              <span className="sr-only">{streamIsPlaying ? strings.ButtonPause : strings.ButtonPlay}</span>
              <p className="pl-2 pr-1 text-sm font-semibold" aria-hidden="true">
                {timeRemaining}
              </p>
            </button>

            {libraryItemIdStreaming && !streamingFromDifferentLibrary && (
              <Tooltip html text={isQueued ? strings.MessageRemoveFromPlayerQueue : strings.MessageAddToPlayerQueue} className={isQueued ? 'text-success' : ''} direction="top">
                <IconBtn icon={isQueued ? 'playlist_add_check' : 'playlist_play'} borderless onClick={queueBtnClick} />
              </Tooltip>
            )}

            <Tooltip html text={userIsFinished ? strings.MessageMarkAsNotFinished : strings.MessageMarkAsFinished} direction="top">
              <ReadIconBtn disabled={isProcessingReadUpdate} isRead={userIsFinished} borderless className="mx-1 mt-0.5" onClick={() => toggleFinished()} />
            </Tooltip>

            <Tooltip html text={strings.LabelYourPlaylists} direction="top">
              <IconBtn icon="playlist_add" ariaLabel={strings.LabelYourPlaylists} borderless onClick={() => onAddToPlaylist(episode)} />
            </Tooltip>

            {userCan(user, 'update') && <IconBtn icon="edit" borderless onClick={() => onEdit(episode)} />}
            {userCan(user, 'delete') && <IconBtn icon="close" ariaLabel={strings.HeaderRemoveEpisode} borderless onClick={() => onRemove(episode)} />}
          </div>
        </div>
        {showCheckbox && <div className="hidden md:block w-12 min-w-12" />}
      </div>

      {(isSelected || isSelectionMode) && (
        <div
          className="absolute top-0 left-0 w-full h-full bg-black/10 z-10 cursor-pointer"
          onClick={(e) => {
            e.stopPropagation()
            select(!isSelected)
          }}
        />
      )}
      <div className={cn('hidden md:block md:w-12 md:min-w-12 md:-right-0 md:absolute md:top-0 h-full transform transition-transform z-20', !showCheckbox ? 'translate-x-24' : 'translate-x-0')}>
        <div className="flex h-full items-center">
          <div className="mx-1">
            <Checkbox value={isSelected} onChange={select} checkboxBg="bg" ariaLabel="Select episode" />
          </div>
        </div>
      </div>

      {!userIsFinished && <div className="absolute bottom-0 left-0 h-0.5 bg-warning" style={{ width: itemProgressPercent * 100 + '%' }} />}
    </div>
  )
}
