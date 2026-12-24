import { apiErrorText } from '@/lib/http'
import { useEffect, useRef, useState } from 'react'
import { updateEpisode } from '@/api/podcasts'
import type { LibraryItem, PodcastEpisode } from '@/api/types/library-item'
import { episodeTypes } from '@/lib/constants'
import { formatJsDate } from '@/lib/format'
import { useStrings } from '@/lib/i18n'
import { toast } from '@/lib/toast'
import { Btn } from '../../../ui/Btn'
import { Dropdown } from '../../../ui/Dropdown'
import { RichTextEditor } from '../../../ui/RichTextEditor'
import { TextareaWithLabel } from '../../../ui/TextareaWithLabel'
import { TextInputWithLabel } from '../../../ui/TextInputWithLabel'

export interface EpisodeTabProps {
  processing: boolean
  onProcessingChange: (processing: boolean) => void
  libraryItem: LibraryItem
  episode: PodcastEpisode | null
  onClose: () => void
  onSelectTab: (tab: 'details' | 'match') => void
}

interface NewEpisode {
  season: string | null
  episode: string | null
  episodeType: string | null
  title: string | null
  subtitle: string | null
  description: string | null
  pubDate: string | null
  publishedAt: number | null
}

const emptyEpisode: NewEpisode = { season: null, episode: null, episodeType: null, title: null, subtitle: null, description: null, pubDate: null, publishedAt: null }

/** Legacy `getUpdatePayload`: every field that differs from the episode, compared with `!=` like legacy. */
function getUpdatePayload(newEpisode: NewEpisode, episode: PodcastEpisode): Partial<NewEpisode> {
  const updatePayload: Record<string, unknown> = {}
  for (const key of Object.keys(newEpisode) as (keyof NewEpisode)[]) {
    const current: unknown = episode[key]
    if (newEpisode[key] != current) updatePayload[key] = newEpisode[key]
  }
  return updatePayload as Partial<NewEpisode>
}

/** Legacy `components/modals/podcast/tabs/EpisodeDetails.vue`. */
export function EpisodeDetails({ processing, onProcessingChange, libraryItem, episode, onClose }: EpisodeTabProps) {
  const strings = useStrings()
  const [newEpisode, setNewEpisode] = useState<NewEpisode>(emptyEpisode)
  const [pubDateInput, setPubDateInput] = useState<string | null>(null)
  const pubDateRef = useRef<HTMLInputElement>(null)
  const set = (patch: Partial<NewEpisode>) => setNewEpisode((e) => ({ ...e, ...patch }))

  // Legacy `init` (watch `episode`, immediate).
  useEffect(() => {
    if (!episode) return
    setNewEpisode({
      season: episode.season || '',
      episode: episode.episode || '',
      episodeType: episode.episodeType || '',
      title: episode.title || '',
      subtitle: episode.subtitle || '',
      description: episode.description || '',
      pubDate: episode.pubDate || '',
      publishedAt: episode.publishedAt
    })
    setPubDateInput(episode.pubDate ? formatJsDate(new Date(episode.pubDate), "yyyy-MM-dd'T'HH:mm") : null)
  }, [episode])

  const updatePubDate = (val: string) => {
    setPubDateInput(val)
    if (val) set({ pubDate: formatJsDate(new Date(val), 'E, d MMM yyyy HH:mm:ssxx'), publishedAt: new Date(val).valueOf() })
    else set({ pubDate: null, publishedAt: null })
  }

  const items = episodeTypes.map((e) => ({ text: strings[e.descriptionKey] || e.text, value: e.value as string }))

  const updateDetails = async (updatedDetails: Partial<NewEpisode>): Promise<boolean> => {
    if (!episode) return false
    onProcessingChange(true)
    const updateResult = await updateEpisode(libraryItem.id, episode.id, updatedDetails).catch((error: unknown) => {
      console.error('Failed update episode', error)
      toast.error(apiErrorText(error) || strings.ToastFailedToUpdate)
      return false
    })
    onProcessingChange(false)
    if (updateResult) {
      toast.success(strings.ToastItemUpdateSuccess)
      return true
    }
    return false
  }

  /** `null` when nothing was sent because of a problem, `false` when there was nothing to update or it failed. */
  const submit = async (): Promise<boolean | null> => {
    if (processing || !episode) return null
    // Check pubdate is valid if it is being updated. Cannot be set to null in the web client
    if (newEpisode.pubDate === null && pubDateRef.current?.validity?.badInput) {
      toast.error(strings.ToastDateTimeInvalidOrIncomplete)
      return null
    }
    const updatedDetails = getUpdatePayload(newEpisode, episode)
    if (!Object.keys(updatedDetails).length) {
      toast.info(strings.ToastNoUpdatesNecessary)
      return false
    }
    return updateDetails(updatedDetails)
  }

  const saveAndClose = async () => {
    const wasUpdated = await submit()
    if (wasUpdated !== null) onClose()
  }

  const enclosureUrl = episode?.enclosure?.url

  return (
    <div>
      <div className="flex flex-wrap">
        <div className="w-1/5 p-1">
          <TextInputWithLabel value={newEpisode.season} onChange={(v) => set({ season: v })} trimWhitespace label={strings.LabelSeason} />
        </div>
        <div className="w-1/5 p-1">
          <TextInputWithLabel value={newEpisode.episode} onChange={(v) => set({ episode: v })} trimWhitespace label={strings.LabelEpisode} />
        </div>
        <div className="w-1/5 p-1">
          <Dropdown value={newEpisode.episodeType} onChange={(v) => set({ episodeType: v })} label={strings.LabelEpisodeType} items={items} small />
        </div>
        <div className="w-2/5 p-1">
          <TextInputWithLabel ref={pubDateRef} value={pubDateInput} onChange={updatePubDate} type="datetime-local" label={strings.LabelPubDate} />
        </div>
        <div className="w-full p-1">
          <TextInputWithLabel value={newEpisode.title} onChange={(v) => set({ title: v })} label={strings.LabelTitle} trimWhitespace />
        </div>
        <div className="w-full p-1">
          <TextareaWithLabel value={newEpisode.subtitle} onChange={(v) => set({ subtitle: v })} label={strings.LabelSubtitle} rows={3} />
        </div>
        <div className="w-full p-1">
          <RichTextEditor label={strings.LabelDescription} value={newEpisode.description} onChange={(v) => set({ description: v })} />
        </div>
      </div>
      <div className="flex items-center justify-end pt-4">
        {/* desktop */}
        <Btn onClick={() => void submit()} className="mx-2 hidden md:block">
          {strings.ButtonSave}
        </Btn>
        <Btn onClick={() => void saveAndClose()} className="mx-2 hidden md:block">
          {strings.ButtonSaveAndClose}
        </Btn>
        {/* mobile */}
        <Btn onClick={() => void saveAndClose()} className="mx-2 md:hidden">
          {strings.ButtonSave}
        </Btn>
      </div>
      {enclosureUrl ? (
        <div className="pb-4 pt-6">
          <TextInputWithLabel value={enclosureUrl} readonly className="text-xs">
            <label className="px-1 text-xs text-gray-200 font-semibold">{strings.LabelEpisodeUrlFromRssFeed}</label>
          </TextInputWithLabel>
        </div>
      ) : (
        <div className="py-4">
          <p className="text-xs text-gray-300 font-semibold">{strings.LabelEpisodeNotLinkedToRssFeed}</p>
        </div>
      )}
    </div>
  )
}
