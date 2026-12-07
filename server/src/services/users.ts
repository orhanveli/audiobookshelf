import { eq, sql } from 'drizzle-orm'
import type { Database } from 'bun:sqlite'
import type { UserRow } from '../app'
import type { Db } from '../db'
import { users } from '../db/schema'

/** Legacy `User.getDefaultPermissionsForUserType`. */
export function defaultPermissions(type: string) {
  const elevated = type === 'root' || type === 'admin'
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
    librariesAccessible: [] as string[],
    itemTagsSelected: [] as string[]
  }
}

export class UserService {
  constructor(
    private readonly db: Db,
    private readonly sqlite: Database
  ) {}

  async getById(id: string | null | undefined): Promise<UserRow | null> {
    if (!id) return null
    return (await this.db.select().from(users).where(eq(users.id, id)).limit(1))[0] ?? null
  }

  /** JWTs minted before 2.3.0 carry the pre-UUID user id, kept in `extraData.oldUserId`. */
  async getByIdOrOldId(id: string | null | undefined): Promise<UserRow | null> {
    if (!id) return null
    // The id lookup uses the primary key; the json_extract scan only runs for a pre-2.3.0 token.
    return (await this.getById(id)) ?? (await this.db.select().from(users).where(sql`json_extract(${users.extraData}, '$.oldUserId') = ${id}`).limit(1))[0] ?? null
  }

  /** Case-insensitive, like legacy (`lower(username) = lower(input)`). */
  async getByUsername(username: string): Promise<UserRow | null> {
    if (!username) return null
    return (await this.db.select().from(users).where(sql`lower(${users.username}) = ${username.toLowerCase()}`).limit(1))[0] ?? null
  }

  /**
   * Legacy `Database.createRootUser`: only when no root exists yet, checked and inserted in one immediate transaction
   * (R10) so two concurrent /init calls cannot both win. `token` is the old non-expiring access token legacy stores.
   */
  createRoot(fields: { username: string; pash: string; token: (id: string) => Promise<string> }): Promise<boolean> {
    const id = crypto.randomUUID()
    return fields.token(id).then((token) => {
      const now = new Date()
      return this.sqlite
        .transaction(() => {
          if (this.db.select({ id: users.id }).from(users).where(eq(users.type, 'root')).limit(1).all().length > 0) return false
          this.db
            .insert(users)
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
        })
        .immediate()
    })
  }
}
