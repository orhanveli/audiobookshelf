import { create } from 'zustand'
import type { ServerSettings } from '@/api/types/server-settings'
import type { EReaderDevice, MediaProgress, User } from '@/api/types/user'

export interface SessionState {
  user: User | null
  accessToken: string | null
  serverSettings: ServerSettings | null
  source: string | null
  ereaderDevices: EReaderDevice[]
}

interface SessionActions {
  /** Writes or removes localStorage `token` (legacy `user/setAccessToken`). */
  setAccessToken: (token: string | null) => void
  setUser: (user: User | null) => void
  /** Ignores a missing payload, like legacy `setServerSettings`. */
  setServerSettings: (settings: ServerSettings) => void
  /** Legacy `user/updateMediaProgress`: `null` removes, otherwise replaces by id or appends. */
  updateMediaProgress: (id: string, data: MediaProgress | null) => void
  clear: () => void
}

const initialState: SessionState = { user: null, accessToken: null, serverSettings: null, source: null, ereaderDevices: [] }

export const useSession = create<SessionState & SessionActions>()((set) => ({
  ...initialState,
  setAccessToken: (token) => {
    if (token) localStorage.setItem('token', token)
    else localStorage.removeItem('token')
    set({ accessToken: token || null })
  },
  setUser: (user) => set({ user }),
  setServerSettings: (settings) => {
    if (settings) set({ serverSettings: settings })
  },
  updateMediaProgress: (id, data) =>
    set((s) => {
      if (!s.user) return {}
      const progress = s.user.mediaProgress
      let next: MediaProgress[]
      if (!data) next = progress.filter((p) => p.id !== id)
      else if (progress.some((p) => p.id === id)) next = progress.map((p) => (p.id === id ? data : p))
      else next = [...progress, data]
      return { user: { ...s.user, mediaProgress: next } }
    }),
  clear: () => {
    localStorage.removeItem('token')
    set({ user: null, accessToken: null })
  }
}))

/** Store handle for code outside React (`session.getState()`, `session.subscribe`). */
export const session = useSession
