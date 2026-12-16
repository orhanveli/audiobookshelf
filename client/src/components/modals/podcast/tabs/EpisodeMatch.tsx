import { apiErrorText } from '@/lib/http'
import { useEffect, useState, type FormEvent } from 'react'
import { searchEpisode, updateEpisode } from '@/api/podcasts'
import type { PodcastFeedEpisode } from '@/api/types/misc'
import { dateDistanceFromNow } from '@/lib/format'
import { useStrings } from '@/lib/i18n'
import { toast } from '@/lib/toast'
import { Btn } from '../../../ui/Btn'
import { TextInputWithLabel } from '../../../ui/TextInputWithLabel'
import { Alert } from '../../../widgets/Alert'
import type { EpisodeTabProps } from './EpisodeDetails'

/** Legacy `components/modals/podcast/tabs/EpisodeMatch.vue`: find the episode in the podcast's RSS feed and copy its details. */
export function EpisodeMatch({ processing, onProcessingChange, libraryItem, episode, onSelectTab }: EpisodeTabProps) {
  const strings = useStrings()
  const [episodeTitle, setEpisodeTitle] = useState('')
  const [searchedTitle, setSearchedTitle] = useState<string | null>(null)
  const [episodesFound, setEpisodesFound] = useState<PodcastFeedEpisode[]>([])
  const podcastFeedUrl = libraryItem.mediaType === 'podcast' ? libraryItem.media.metadata.feedUrl : null

  // Legacy `init` (watch `episode`, immediate).
  useEffect(() => {
    if (!episode) return
    setSearchedTitle(null)
    setEpisodesFound([])
    setEpisodeTitle(episode.title || '')
  }, [episode])

  const getUpdatePayload = (episodeData: Record<string, unknown>) => {
    const updatePayload: Record<string, unknown> = {}
    const current = (episode ?? {}) as Record<string, unknown>
    for (const key in episodeData) {
      if (key === 'enclosure') {
        if (!current.enclosure || JSON.stringify(current.enclosure) !== JSON.stringify(episodeData.enclosure)) updatePayload[key] = { ...(episodeData.enclosure as object) }
      } else if (episodeData[key] != current[key]) {
        updatePayload[key] = episodeData[key]
      }
    }
    return updatePayload
  }

  const selectEpisode = (ep: PodcastFeedEpisode) => {
    if (!episode) return
    const updatePayload = getUpdatePayload({
      title: ep.title || '',
      subtitle: ep.subtitle || '',
      description: ep.description || '',
      enclosure: ep.enclosure || null,
      episode: ep.episode || '',
      episodeType: ep.episodeType || '',
      season: ep.season || '',
      pubDate: ep.pubDate || '',
      publishedAt: ep.publishedAt
    })
    if (!Object.keys(updatePayload).length) return void toast.info(strings.ToastNoUpdatesNecessary)

    onProcessingChange(true)
    updateEpisode(libraryItem.id, episode.id, updatePayload)
      .then(() => {
        onProcessingChange(false)
        toast.success(strings.ToastPodcastEpisodeUpdated)
        onSelectTab('details')
      })
      .catch((error: unknown) => {
        console.error('Failed update episode', error)
        onProcessingChange(false)
        toast.error(apiErrorText(error) || 'Failed to update episode')
      })
  }

  const submitForm = (e: FormEvent) => {
    e.preventDefault()
    if (!episodeTitle || !episodeTitle.length) return void toast.error(strings.ToastTitleRequired)
    setSearchedTitle(episodeTitle)
    onProcessingChange(true)
    searchEpisode(libraryItem.id, episodeTitle)
      .then((results) => {
        setEpisodesFound(results.episodes.map((r) => r.episode))
        onProcessingChange(false)
      })
      .catch((error: unknown) => {
        console.error('Failed to search for episode', error)
        toast.error(apiErrorText(error) || 'Failed to search for episode')
        onProcessingChange(false)
      })
  }

  return (
    <div style={{ minHeight: '200px' }}>
      {!podcastFeedUrl ? (
        <div className="py-8">
          <Alert type="error">{strings.MessagePodcastHasNoRSSFeedForMatching}</Alert>
        </div>
      ) : (
        <>
          <form onSubmit={submitForm}>
            <div className="flex mb-2">
              <TextInputWithLabel value={episodeTitle} onChange={setEpisodeTitle} disabled={processing} label={strings.LabelEpisodeTitle} className="pr-1" />
              <Btn className="mt-5 ml-1" loading={processing} type="submit">
                {strings.ButtonSearch}
              </Btn>
            </div>
          </form>
          {!processing && searchedTitle && !episodesFound.length && (
            <div className="w-full py-8">
              <p className="text-center text-lg">{strings.MessageNoEpisodeMatchesFound}</p>
            </div>
          )}
          {episodesFound.map((ep, index) => (
            <div
              key={index}
              className="w-full py-4 border-b border-white/5 hover:bg-gray-300/10 cursor-pointer px-2"
              onClick={(e) => {
                e.stopPropagation()
                selectEpisode(ep)
              }}
            >
              {ep.episode && <p className="font-semibold text-gray-200">#{ep.episode}</p>}
              <p className="break-words mb-1">{ep.title}</p>
              {ep.subtitle && <p className="mb-1 text-sm text-gray-300 line-clamp-2">{ep.subtitle}</p>}
              <p className="text-xs text-gray-400">Published {ep.publishedAt ? dateDistanceFromNow(ep.publishedAt) : 'Unknown'}</p>
            </div>
          ))}
        </>
      )}
    </div>
  )
}
