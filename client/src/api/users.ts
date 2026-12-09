import { useQuery } from '@tanstack/react-query'
import { api } from '@/lib/http'
import { queryClient } from './query-client'
import type { ListeningStats, ListeningSession, SessionsPage, UserDetail, UserWithSession } from './types/config'

/** Query keys of the user screens (own root, `['users', …]`). */
export const userKeys = {
  list: () => ['users', 'list'] as const,
  all: () => ['users', 'all'] as const,
  detail: (id: string) => ['users', 'detail', id] as const,
  listeningSessions: (id: string, page: number, itemsPerPage: number) => ['users', 'detail', id, 'listening-sessions', page, itemsPerPage] as const,
  listeningStats: (id: string) => ['users', 'detail', id, 'listening-stats'] as const
}

const byCreatedAt = <T extends { createdAt: number }>(users: T[]) => [...users].sort((a, b) => a.createdAt - b.createdAt)

/** `GET /api/users?include=latestSession`, oldest first. */
export function useUsersWithLatestSession() {
  return useQuery({ queryKey: userKeys.list(), queryFn: async () => byCreatedAt((await api.get<{ users: UserWithSession[] }>('/api/users', { query: { include: 'latestSession' } })).users) })
}

/** `GET /api/users`, oldest first (user filter of the sessions page, API key user list). */
export function useAllUsers() {
  return useQuery({ queryKey: userKeys.all(), queryFn: async () => byCreatedAt((await api.get<{ users: UserWithSession[] }>('/api/users')).users) })
}

/** Legacy `addUpdateUser` of the users table (socket `user_added` / `user_updated`). */
export function addUpdateUserInList(user: UserWithSession): void {
  queryClient.setQueryData<UserWithSession[]>(userKeys.list(), (old) => {
    if (!old) return old
    return old.some((u) => u.id === user.id) ? old.map((u) => (u.id === user.id ? user : u)) : [...old, user]
  })
}

export function removeUserFromList(user: { id: string }): void {
  queryClient.setQueryData<UserWithSession[]>(userKeys.list(), (old) => old?.filter((u) => u.id !== user.id))
}

/** Always asks the server (legacy `asyncData` on every visit). */
export function fetchUser(id: string): Promise<UserDetail> {
  return queryClient.fetchQuery({ queryKey: userKeys.detail(id), queryFn: () => api.get<UserDetail>(`/api/users/${id}`), staleTime: 0 })
}

/** The user the route loader fetched; not refetched while the page is open. */
export function useUser(id: string) {
  return useQuery({ queryKey: userKeys.detail(id), queryFn: () => api.get<UserDetail>(`/api/users/${id}`), staleTime: Infinity })
}

/** Legacy `init()` of the user page: a failed request leaves an empty object. */
export function useUserListeningSessions(id: string, page: number, itemsPerPage: number) {
  return useQuery({
    queryKey: userKeys.listeningSessions(id, page, itemsPerPage),
    queryFn: async (): Promise<Partial<SessionsPage>> => {
      try {
        return (await api.get<SessionsPage | null>(`/api/users/${id}/listening-sessions`, { query: { page, itemsPerPage } })) || {}
      } catch (error) {
        console.error('Failed to load listening sesions', error)
        return {}
      }
    },
    staleTime: 0,
    gcTime: 0
  })
}

export function useUserListeningStats(id: string) {
  return useQuery({
    queryKey: userKeys.listeningStats(id),
    queryFn: async (): Promise<ListeningStats> => {
      try {
        return (await api.get<ListeningStats>(`/api/users/${id}/listening-stats`)) ?? {}
      } catch (error) {
        console.error('Failed to load listening sesions', error)
        return {}
      }
    },
    staleTime: 0,
    gcTime: 0
  })
}

export type { ListeningSession }
