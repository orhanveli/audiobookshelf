import { and, eq, inArray, sql, type SQL } from 'drizzle-orm'
import { canAccessExplicitContent } from '../auth/item-access'
import { books, podcasts, type UserRow } from '../db/schema'

/**
 * Legacy `getUserPermissionBookWhereQuery` / `getUserPermissionPodcastWhereQuery`: the SQL form of the explicit-content and
 * tag rules of `checkCanAccessLibraryItem` (library access is the caller's `libraryId`). Undefined when nothing is filtered.
 * Legacy's `explicit = 0` also hides a NULL `explicit`, which the per-item check allows; ported as is.
 */
function permissionWhere(user: UserRow, table: typeof books | typeof podcasts): SQL | undefined {
  const perms = user.permissions
  const where: SQL[] = []
  if (!canAccessExplicitContent(user)) where.push(eq(table.explicit, false))
  if (!perms?.accessAllTags && !perms?.selectedTagsNotAccessible && !perms?.itemTagsSelected?.length) {
    // Empty allow-list: the per-item check denies every item. An empty block-list denies nothing.
    where.push(sql`1 = 0`)
  } else if (!perms?.accessAllTags && perms?.itemTagsSelected?.length) {
    const matches = sql`(SELECT count(*) FROM json_each(${table.tags}) WHERE json_valid(${table.tags}) AND ${inArray(sql`json_each.value`, perms.itemTagsSelected)})`
    where.push(perms.selectedTagsNotAccessible ? sql`${matches} = 0` : sql`${matches} >= 1`)
  }
  return where.length ? and(...where) : undefined
}

export const userPermissionBookWhere = (user: UserRow): SQL | undefined => permissionWhere(user, books)
export const userPermissionPodcastWhere = (user: UserRow): SQL | undefined => permissionWhere(user, podcasts)
