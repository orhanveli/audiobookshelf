import type { HotkeyName } from './constants'
import type { QueueItem } from '@/stores/player'

// Typed command bus for the imperative legacy `$eventBus` commands that neither Query nor Zustand fits.

export interface PlayItemRequest {
  libraryItemId: string
  episodeId?: string | null
  queueItems?: QueueItem[]
  startTime?: number
}

export interface BusEvents {
  'play-item': PlayItemRequest
  'pause-item': { libraryItemId: string; episodeId?: string | null }
  'play-queue-item': { index: number }
  'playback-seek': number
  'playback-time-update': number
  'user-session-closed': string
  'player-hotkey': HotkeyName
  'reader-hotkey': HotkeyName
  'modal-hotkey': HotkeyName
}

type Listener<E extends keyof BusEvents> = (payload: BusEvents[E]) => void

const listeners = new Map<keyof BusEvents, Set<(payload: never) => void>>()

export const bus = {
  emit<E extends keyof BusEvents>(event: E, payload: BusEvents[E]): void {
    listeners.get(event)?.forEach((l) => (l as Listener<E>)(payload))
  },
  /** Returns the unsubscribe function. */
  on<E extends keyof BusEvents>(event: E, listener: Listener<E>): () => void {
    let set = listeners.get(event)
    if (!set) listeners.set(event, (set = new Set()))
    set.add(listener)
    return () => bus.off(event, listener)
  },
  off<E extends keyof BusEvents>(event: E, listener: Listener<E>): void {
    listeners.get(event)?.delete(listener)
  }
}
