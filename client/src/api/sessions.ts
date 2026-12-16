import { api } from '@/lib/http'
import type { ListeningSession, SessionsPage } from './types/config'

export interface SessionsRequest {
  page: number
  itemsPerPage: number
  sort: string
  desc: boolean
  user?: string
}

/** `GET /api/sessions?page&itemsPerPage&sort&desc[&user]` (legacy's parameter order); `null` on failure. */
export async function loadSessions({ page, itemsPerPage, sort, desc, user }: SessionsRequest): Promise<SessionsPage | null> {
  try {
    return await api.get<SessionsPage>('/api/sessions', { query: { page, itemsPerPage, sort, desc: desc ? '1' : '0', ...(user ? { user } : {}) } })
  } catch (error) {
    console.error('Failed to load listening sessions', error)
    return null
  }
}

/** `GET /api/sessions/open`; `null` on failure. */
export async function loadOpenSessions(): Promise<{ sessions: ListeningSession[]; shareSessions: ListeningSession[] } | null> {
  try {
    const data = await api.get<{ sessions?: ListeningSession[]; shareSessions?: ListeningSession[] }>('/api/sessions/open')
    return { sessions: (data.sessions || []).map((s) => ({ ...s, open: true })), shareSessions: data.shareSessions || [] }
  } catch (error) {
    console.error('Failed to load open sessions', error)
    return null
  }
}
