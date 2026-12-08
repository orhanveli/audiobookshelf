import { eq } from 'drizzle-orm'
import type { Db } from '../../db'
import type { UserBookmark } from '../../db/json-types'
import { users, type UserRow } from '../../db/schema'
import { logger } from '../../lib/logger'

/** A bookmark as legacy stores it: `time` is whatever the body sent (a number, or a numeric string). */
export type StoredBookmark = Omit<UserBookmark, 'time'> & { time: unknown }

/**
 * Legacy `User` bookmark methods (`findBookmark`, `createBookmark`, `updateBookmark`, `removeBookmark`) on the request's user.
 * They change `user.bookmarks` in place, like legacy's instance, and save the column with `updatedAt`.
 */
export class BookmarkService {
  constructor(private readonly deps: { db: Db }) {}

  private list(user: UserRow): StoredBookmark[] {
    // Legacy's model default is []; a null column would throw there.
    if (!Array.isArray(user.bookmarks)) user.bookmarks = []
    return user.bookmarks as StoredBookmark[]
  }

  private save(user: UserRow): void {
    user.updatedAt = new Date()
    this.deps.db.transaction((tx) => tx.update(users).set({ bookmarks: user.bookmarks, updatedAt: user.updatedAt }).where(eq(users.id, user.id)).run(), { behavior: 'immediate' })
  }

  /** Legacy `findBookmark`: loose `==` on the time, so `'1'` finds `1`. */
  find(user: UserRow, libraryItemId: string, time: unknown): StoredBookmark | undefined {
    return this.list(user).find((bm) => bm.libraryItemId === libraryItemId && bm.time == time)
  }

  /** Legacy `createBookmark`: an existing bookmark at that time is renamed (saved only when the title differs) and returned. */
  create(user: UserRow, libraryItemId: string, time: unknown, title: string): StoredBookmark {
    const existing = this.find(user, libraryItemId, time)
    if (existing) {
      logger.warn('[User] Create Bookmark already exists for this time')
      if (existing.title !== title) {
        existing.title = title
        this.save(user)
      }
      return existing
    }
    const bookmark: StoredBookmark = { libraryItemId, time, title, createdAt: Date.now() }
    this.list(user).push(bookmark)
    this.save(user)
    return bookmark
  }

  /** Legacy `updateBookmark`: null when there is none at that time. */
  update(user: UserRow, libraryItemId: string, time: unknown, title: string): StoredBookmark | null {
    const bookmark = this.find(user, libraryItemId, time)
    if (!bookmark) {
      logger.error('[User] updateBookmark not found')
      return null
    }
    bookmark.title = title
    this.save(user)
    return bookmark
  }

  /** Legacy `removeBookmark`: found with `==`, filtered with `!==` (a string time is found but kept), saved either way. */
  remove(user: UserRow, libraryItemId: string, time: number): boolean {
    if (!this.find(user, libraryItemId, time)) {
      logger.error('[User] removeBookmark not found')
      return false
    }
    user.bookmarks = this.list(user).filter((bm) => bm.libraryItemId !== libraryItemId || bm.time !== time) as UserBookmark[]
    this.save(user)
    return true
  }
}
