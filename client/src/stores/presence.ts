import { create } from 'zustand'
import type { OnlineUser } from '@/api/types/user'

interface PresenceState {
  usersOnline: OnlineUser[]
  setUsersOnline: (users: OnlineUser[]) => void
  updateUserOnline: (user: OnlineUser) => void
  removeUserOnline: (user: Pick<OnlineUser, 'id'>) => void
}

/** Legacy `store/users.js`; filled from the socket only. */
export const usePresence = create<PresenceState>()((set) => ({
  usersOnline: [],
  setUsersOnline: (users) => set({ usersOnline: users }),
  updateUserOnline: (user) => set((s) => (s.usersOnline.some((u) => u.id === user.id) ? { usersOnline: s.usersOnline.map((u) => (u.id === user.id ? user : u)) } : { usersOnline: [...s.usersOnline, user] })),
  removeUserOnline: (user) => set((s) => ({ usersOnline: s.usersOnline.filter((u) => u.id !== user.id) }))
}))
