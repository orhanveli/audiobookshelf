import type { UserRow } from '../db/schema'
import type { LibraryItemExpanded } from '../services/library-items'
import { canAccessLibrary } from './library-access'

// Legacy `User` getters (`models/User.js`): the permission, and only while the account is active.
/** Legacy `User.isAdminOrUp`. */
export const isAdminOrUp = (user: Pick<UserRow, 'type'>): boolean => user.type === 'admin' || user.type === 'root'
export const canAccessExplicitContent = (user: UserRow): boolean => !!user.permissions?.accessExplicitContent && !!user.isActive
export const canDelete = (user: UserRow): boolean => !!user.permissions?.delete && !!user.isActive
export const canUpdate = (user: UserRow): boolean => !!user.permissions?.update && !!user.isActive
export const canDownload = (user: UserRow): boolean => !!user.permissions?.download && !!user.isActive
export const canUpload = (user: UserRow): boolean => !!user.permissions?.upload && !!user.isActive

/** Legacy `User.checkCanAccessLibraryItemWithTags`: block-list (`selectedTagsNotAccessible`) or allow-list of `itemTagsSelected`. */
function canAccessWithTags(user: UserRow, tags: string[] | null): boolean {
  const perms = user.permissions
  if (perms?.accessAllTags) return true
  const itemTagsSelected = perms?.itemTagsSelected || []
  if (perms?.selectedTagsNotAccessible) {
    if (!tags?.length) return true
    return tags.every((tag) => !itemTagsSelected.includes(tag))
  }
  if (!tags?.length) return false
  return itemTagsSelected.some((tag) => tags.includes(tag))
}

/** What the access check reads of an item: legacy also runs it on items loaded with only these attributes (`User.createUpdateMediaProgressFromPayload`). */
export type AccessCheckedItem = Pick<LibraryItemExpanded, 'libraryId'> & { media: Pick<LibraryItemExpanded['media'], 'explicit' | 'tags'> }

/** Legacy `User.checkCanAccessLibraryItem`: library access, then explicit content, then tags. */
export function checkCanAccessLibraryItem(user: UserRow, item: AccessCheckedItem): boolean {
  if (!canAccessLibrary(user, item.libraryId!)) return false
  if (item.media.explicit && !canAccessExplicitContent(user)) return false
  return canAccessWithTags(user, item.media.tags)
}
