import type { UserRow } from '../db/schema'

/** Legacy `User.checkCanAccessLibrary`. */
export function canAccessLibrary(user: UserRow, libraryId: string): boolean {
  const perms = user.permissions
  if (perms?.accessAllLibraries) return true
  if (!perms?.librariesAccessible) return false
  return perms.librariesAccessible.includes(libraryId)
}

/** Recipients of an event about something in the library, for `RealtimePort.emitter`. Legacy sends most of them to everyone. */
export const usersOfLibrary = (libraryId: string | null) => (user: UserRow): boolean => canAccessLibrary(user, libraryId!)
