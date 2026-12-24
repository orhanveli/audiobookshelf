import { eq, sql } from 'drizzle-orm'
import { isAdminOrUp } from '../auth/item-access'
import type { Db } from '../db'
import { users, type UserRow } from '../db/schema'
import type { UserPermissions } from '../db/json-types'

/** Legacy `User.getDefaultPermissionsForUserType`. */
export function defaultPermissions(type: string): UserPermissions {
  const elevated = isAdminOrUp({ type })
  return {
    download: true,
    update: elevated,
    delete: type === 'root',
    upload: elevated,
    createEreader: elevated,
    accessAllLibraries: true,
    accessAllTags: true,
    accessExplicitContent: elevated,
    selectedTagsNotAccessible: false,
    librariesAccessible: [],
    itemTagsSelected: []
  }
}

export class UserService {
  private readonly db: Db

  constructor({ db }: { db: Db }) {
    this.db = db
  }

  async getById(id: string | null | undefined): Promise<UserRow | null> {
    if (!id) return null
    return (await this.db.select().from(users).where(eq(users.id, id)).limit(1))[0] ?? null
  }

  /** JWTs minted before 2.3.0 carry the pre-UUID user id, kept in `extraData.oldUserId`. */
  async getByIdOrOldId(id: string | null | undefined): Promise<UserRow | null> {
    if (!id) return null
    // The id lookup uses the primary key; the json_extract scan only runs for a pre-2.3.0 token.
    return (
      (await this.getById(id)) ??
      (
        await this.db
          .select()
          .from(users)
          .where(sql`json_extract(${users.extraData}, '$.oldUserId') = ${id}`)
          .limit(1)
      )[0] ??
      null
    )
  }

  /** Case-insensitive, like legacy (`lower(username) = lower(input)`). */
  async getByUsername(username: string): Promise<UserRow | null> {
    if (!username) return null
    return (
      (
        await this.db
          .select()
          .from(users)
          .where(sql`lower(${users.username}) = ${username.toLowerCase()}`)
          .limit(1)
      )[0] ?? null
    )
  }

  /** Legacy socket auth `user.lastSeen = Date.now(); user.save({ hooks: false })`: Sequelize also bumps `updatedAt`. */
  async touchLastSeen(userId: string, at: Date): Promise<void> {
    this.db.transaction((tx) => tx.update(users).set({ lastSeen: at, updatedAt: at }).where(eq(users.id, userId)).run(), { behavior: 'immediate' })
  }

  /**
   * Legacy `Database.createRootUser`: only when no root exists yet, checked and inserted in one immediate transaction
   * (R10, see PORTING step 6) so two concurrent /init calls cannot both win. `token` is the old non-expiring access token legacy stores.
   */
  createRoot(fields: { username: string; pash: string; token: (id: string) => Promise<string> }): Promise<boolean> {
    const id = crypto.randomUUID()
    return fields.token(id).then((token) => {
      const now = new Date()
      return this.db.transaction(
        (tx) => {
          if (tx.select({ id: users.id }).from(users).where(eq(users.type, 'root')).limit(1).all().length > 0) return false
          tx.insert(users)
            .values({
              id,
              type: 'root',
              username: fields.username,
              pash: fields.pash,
              token,
              isActive: true,
              isLocked: false, // Sequelize model default; drizzle would insert NULL
              permissions: defaultPermissions('root'),
              bookmarks: [],
              extraData: { seriesHideFromContinueListening: [] },
              createdAt: now,
              updatedAt: now
            })
            .run()
          return true
        },
        { behavior: 'immediate' }
      )
    })
  }
}
