import type { MediaProgress, User } from './user'
import type { PlaybackSession } from './playback-session'

/** `PlaybackSession.deviceInfo` as the sessions screens read it. */
export interface DeviceInfo {
  clientName?: string
  clientVersion?: string
  osName?: string
  osVersion?: string
  browserName?: string
  manufacturer?: string
  model?: string
  sdkVersion?: string | number
  deviceType?: string
  ipAddress?: string
}

/** A listening session as `GET /api/sessions`, `/api/sessions/open` and `/api/users/:id/listening-sessions` send it. */
export type ListeningSession = Omit<PlaybackSession, 'deviceInfo'> & { deviceInfo: DeviceInfo | null; user?: { id: string; username: string } | null; open?: boolean }

export interface SessionsPage {
  sessions: ListeningSession[]
  total: number
  numPages: number
  page: number
  itemsPerPage: number
  userId?: string | null
}

/** `GET /api/users?include=latestSession`. */
export type UserWithSession = User & { latestSession?: ListeningSession | null }

/** `GET /api/users/:id`: media progress rows carry the item's display fields. */
export type UserDetail = Omit<User, 'mediaProgress'> & {
  mediaProgress: (MediaProgress & { coverPath?: string | null; mediaUpdatedAt?: number; displayTitle?: string; displaySubtitle?: string })[]
}

export interface ListeningStats {
  totalTime?: number
  today?: number
}

/** `GET /api/api-keys`; `apiKey` (the secret) is only in the create response. */
export interface ApiKey {
  id: string
  name: string
  expiresAt: string | null
  lastUsedAt?: string | null
  createdAt: number | string
  isActive: boolean
  userId: string
  user?: { id: string; username: string; type: string } | null
  apiKey?: string
}
