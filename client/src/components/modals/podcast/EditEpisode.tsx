import { apiErrorText } from '@/lib/http'
import { useEffect, useRef, useState } from 'react'
import { getEpisode } from '@/api/podcasts'
import type { PodcastEpisode } from '@/api/types/library-item'
import { bus } from '@/lib/bus'
import { Hotkeys } from '@/lib/constants'
import { useStrings } from '@/lib/i18n'
import { toast } from '@/lib/toast'
import { useUiStore } from '@/stores/ui'
import { Modal } from '../Modal'
import { EpisodeDetails } from './tabs/EpisodeDetails'
import { EpisodeMatch } from './tabs/EpisodeMatch'
import './EditEpisode.css'

type Tab = 'details' | 'match'

/** Legacy `components/modals/podcast/EditEpisode.vue`. Mounted once by GlobalModals; it reads `useUiStore().modals.editEpisode`. */
export function EditEpisode() {
  const strings = useStrings()
  const slot = useUiStore((s) => s.modals.editEpisode)
  const episodeTableEpisodeIds = useUiStore((s) => s.episodeTableEpisodeIds)
  const [episodeItem, setEpisodeItem] = useState<PodcastEpisode | null>(null)
  const [processing, setProcessing] = useState(false)
  const show = !!slot
  const libraryItem = slot?.libraryItem ?? null
  const selectedEpisodeId = slot?.episode.id ?? null
  const selectedTab: Tab = slot?.tab ?? 'details'
  const tabs: { id: Tab; title: string }[] = [
    { id: 'details', title: strings.HeaderDetails },
    { id: 'match', title: strings.HeaderMatch }
  ]
  const title = libraryItem?.media.metadata.title || 'Unknown'

  const close = () => useUiStore.getState().closeGlobalModal('editEpisode')
  /** Legacy `setSelectedEpisode`: the store slot follows the episode shown. */
  const setSelectedEpisode = (episode: PodcastEpisode) => {
    const current = useUiStore.getState().modals.editEpisode
    if (current) useUiStore.getState().openGlobalModal({ ...current, episode })
  }

  // The slot's episode at open: legacy loaded the full episode then; later slot changes are prev/next or socket `item_updated`.
  const openedEpisode = useRef<PodcastEpisode | null>(null)

  // Legacy `show` watcher: on open load the full episode (`fetchFull`); closing on a failure.
  useEffect(() => {
    if (!show) return
    const { modals } = useUiStore.getState()
    const opened = modals.editEpisode
    if (!opened) return
    openedEpisode.current = opened.episode
    setEpisodeItem(null)
    setProcessing(true)
    let cancelled = false
    getEpisode(opened.libraryItem.id, opened.episode.id)
      .then((episode) => {
        if (cancelled) return
        setProcessing(false)
        setEpisodeItem(episode)
      })
      .catch((error: unknown) => {
        if (cancelled) return
        console.error('Failed to fetch episode', opened.episode.id, error)
        setProcessing(false)
        close()
      })
    return () => {
      cancelled = true
    }
  }, [show])

  // Legacy `libraryItemUpdated` (`<id>_updated`): the global socket handler puts the updated episode in the slot.
  useEffect(() => {
    if (!slot || slot.episode === openedEpisode.current) return
    setEpisodeItem(slot.episode)
  }, [slot?.episode])

  const currentEpisodeIndex = episodeTableEpisodeIds.length ? episodeTableEpisodeIds.findIndex((id) => id === selectedEpisodeId) : 0
  const canGoPrev = !!episodeTableEpisodeIds.length && currentEpisodeIndex > 0
  const canGoNext = !!episodeTableEpisodeIds.length && currentEpisodeIndex < episodeTableEpisodeIds.length - 1

  const goToEpisode = async (index: number, failMessage: string) => {
    if (!libraryItem) return
    // Remove focus from active input
    ;(document.activeElement as HTMLElement | null)?.blur?.()
    const episodeId = episodeTableEpisodeIds[index]
    setProcessing(true)
    const episode = await getEpisode(libraryItem.id, episodeId).catch((error: unknown) => {
      toast.error(apiErrorText(error) || failMessage)
      return null
    })
    setProcessing(false)
    if (episode) {
      setEpisodeItem(episode)
      setSelectedEpisode(episode)
    } else {
      console.error('Episode not found', episodeId)
    }
  }
  const goPrevEpisode = () => {
    if (currentEpisodeIndex - 1 < 0) return
    void goToEpisode(currentEpisodeIndex - 1, 'Failed to fetch episode')
  }
  const goNextEpisode = () => {
    if (currentEpisodeIndex >= episodeTableEpisodeIds.length - 1) return
    void goToEpisode(currentEpisodeIndex + 1, 'Failed to fetch book')
  }

  // Legacy `modal-hotkey` listener while open.
  const hotkey = useRef<(action: string) => void>(() => {})
  hotkey.current = (action) => {
    if (action === Hotkeys.Modal.NEXT_PAGE) goNextEpisode()
    else if (action === Hotkeys.Modal.PREV_PAGE) goPrevEpisode()
  }
  useEffect(() => {
    if (!show) return
    return bus.on('modal-hotkey', (action) => hotkey.current(action))
  }, [show])

  const selectTab = (tab: Tab) => {
    if (selectedTab === tab || !slot) return
    useUiStore.getState().openGlobalModal({ ...slot, tab })
    setProcessing(false)
  }

  const tabProps = libraryItem ? { processing, onProcessingChange: setProcessing, libraryItem, episode: episodeItem, onClose: close, onSelectTab: selectTab } : null

  return (
    <Modal
      open={show}
      onOpenChange={(open) => !open && close()}
      name="podcast-episode-edit-modal"
      title={title}
      width={800}
      height="unset"
      processing={processing}
      outerContent={
        <div className="absolute top-0 left-0 p-5 w-2/3 overflow-hidden">
          <p className="text-3xl text-white truncate">{title}</p>
        </div>
      }
    >
      <div className="absolute -top-10 left-0 z-10 w-full flex">
        {tabs.map((tab) => (
          <div key={tab.id} className={`w-28 rounded-t-lg flex items-center justify-center mr-0.5 sm:mr-1 cursor-pointer hover:bg-bg border-t border-l border-r border-black-300 tab text-xs sm:text-base ${selectedTab === tab.id ? 'tab-selected bg-bg pb-px' : 'bg-primary text-gray-400'}`} onClick={() => selectTab(tab.id)}>
            {tab.title}
          </div>
        ))}
      </div>

      <div className="absolute -left-24 top-0 bottom-0 h-full pointer-events-none flex items-center px-6" style={canGoPrev ? undefined : { display: 'none' }}>
        <div
          className="material-symbols text-5xl text-white/50 hover:text-white/90 cursor-pointer pointer-events-auto"
          onClick={(e) => {
            e.stopPropagation()
            e.preventDefault()
            goPrevEpisode()
          }}
          onMouseDown={(e) => e.preventDefault()}
        >
          arrow_back_ios
        </div>
      </div>
      <div className="absolute -right-24 top-0 bottom-0 h-full pointer-events-none flex items-center px-6" style={canGoNext ? undefined : { display: 'none' }}>
        <div
          className="material-symbols text-5xl text-white/50 hover:text-white/90 cursor-pointer pointer-events-auto"
          onClick={(e) => {
            e.stopPropagation()
            e.preventDefault()
            goNextEpisode()
          }}
          onMouseDown={(e) => e.preventDefault()}
        >
          arrow_forward_ios
        </div>
      </div>

      <div className="p-4 w-full text-sm rounded-b-lg rounded-tr-lg bg-bg shadow-lg border border-black-300 relative overflow-y-auto" style={{ maxHeight: '80vh' }}>
        {tabProps && (selectedTab === 'details' ? <EpisodeDetails {...tabProps} /> : <EpisodeMatch {...tabProps} />)}
      </div>
    </Modal>
  )
}
