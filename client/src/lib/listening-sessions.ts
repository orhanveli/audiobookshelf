import { useRef } from 'react'
import type { DeviceInfo } from '@/api/types/config'
import type { QueueItem } from '@/stores/player'
import { useSession } from '@/stores/session'
import { useUiStore } from '@/stores/ui'
import { bus } from './bus'
import { Constants } from './constants'
import { formatDate, secondsToTimestamp } from './format'
import { api } from './http'
import { getString, useStrings } from './i18n'
import { toast } from './toast'

/** Legacy `getDeviceInfoLines` of the sessions tables. */
export function getDeviceInfoLines(deviceInfo: DeviceInfo | null | undefined): string[] {
  if (!deviceInfo) return []
  const lines: string[] = []
  if (deviceInfo.clientName) lines.push(`${deviceInfo.clientName} ${deviceInfo.clientVersion || ''}`)
  if (deviceInfo.osName) lines.push(`${deviceInfo.osName} ${deviceInfo.osVersion}`)
  if (deviceInfo.browserName) lines.push(deviceInfo.browserName)
  if (deviceInfo.manufacturer && deviceInfo.model) lines.push(`${deviceInfo.manufacturer} ${deviceInfo.model}`)
  if (deviceInfo.sdkVersion) lines.push(`SDK Version: ${deviceInfo.sdkVersion}`)
  return lines
}

/** Legacy `getPlayMethodName` (English only, as legacy). */
export function getPlayMethodName(playMethod: number | null | undefined): string {
  if (playMethod === Constants.PlayMethod.DIRECTPLAY) return 'Direct Play'
  if (playMethod === Constants.PlayMethod.TRANSCODE) return 'Transcode'
  if (playMethod === Constants.PlayMethod.DIRECTSTREAM) return 'Direct Stream'
  if (playMethod === Constants.PlayMethod.LOCAL) return 'Local'
  return 'Unknown'
}

interface SessionRef {
  libraryItemId: string
  episodeId: string | null
  displayTitle: string
  currentTime: number
}

interface ItemForQueue {
  id: string
  libraryId: string
  media: { duration?: number; coverPath?: string | null; metadata: { title: string; authors?: { name: string }[] }; episodes?: { id: string; title: string; publishedAt?: number | null; audioFile: { duration?: number } }[] }
}

/**
 * Legacy `clickCurrentTime`: loads the item, asks "Start playback at …?" and, when confirmed, plays it from the session's
 * time (`bus 'play-item'` with a one-item queue). One request at a time.
 */
export function useStartPlaybackAtSessionTime(): (session: SessionRef) => Promise<void> {
  const strings = useStrings()
  const processing = useRef(false)
  return async (session) => {
    if (processing.current) return
    processing.current = true
    const fail = () => {
      toast.error(strings.ToastFailedToLoadData)
      processing.current = false
    }
    let libraryItem: ItemForQueue
    try {
      libraryItem = await api.get<ItemForQueue>(`/api/items/${session.libraryItemId}`)
    } catch (error) {
      console.error('Failed to get library item', error)
      return fail()
    }
    const episode = session.episodeId ? libraryItem.media.episodes?.find((ep) => ep.id === session.episodeId) : null
    if (session.episodeId && !episode) {
      console.error('Episode not found in library item', session.episodeId, libraryItem.media.episodes)
      return fail()
    }
    const dateFormat = useSession.getState().serverSettings?.dateFormat
    const queueItem: QueueItem = episode
      ? {
          libraryItemId: libraryItem.id,
          libraryId: libraryItem.libraryId,
          episodeId: episode.id,
          title: episode.title,
          subtitle: libraryItem.media.metadata.title,
          caption: episode.publishedAt ? getString('LabelPublishedDate', [formatDate(episode.publishedAt, dateFormat)]) : strings.LabelUnknownPublishDate,
          duration: episode.audioFile.duration || null,
          coverPath: libraryItem.media.coverPath || null
        }
      : {
          libraryItemId: libraryItem.id,
          libraryId: libraryItem.libraryId,
          episodeId: null,
          title: libraryItem.media.metadata.title,
          subtitle: (libraryItem.media.metadata.authors ?? []).map((au) => au.name).join(', '),
          caption: '',
          duration: libraryItem.media.duration || null,
          coverPath: libraryItem.media.coverPath || null
        }
    useUiStore.getState().showConfirm({
      message: getString('MessageStartPlaybackAtTime', [session.displayTitle, secondsToTimestamp(session.currentTime)]),
      type: 'yesNo',
      callback: (confirmed) => {
        if (confirmed) bus.emit('play-item', { libraryItemId: libraryItem.id, episodeId: session.episodeId || null, startTime: session.currentTime, queueItems: [queueItem] })
        processing.current = false
      }
    })
  }
}
