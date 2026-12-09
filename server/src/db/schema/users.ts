import { sqliteTable, text } from 'drizzle-orm/sqlite-core'
import type { UserBookmark, UserExtraData, UserPermissions } from '../json-types'
import { jsonText, sequelizeBool, sequelizeDate, uuid } from '../types'

export const users = sqliteTable('users', {
  id: uuid('id').primaryKey(),
  username: text('username'),
  email: text('email'),
  pash: text('pash'),
  type: text('type'),
  token: text('token'),
  isActive: sequelizeBool('isActive').default(false),
  isLocked: sequelizeBool('isLocked').default(false),
  lastSeen: sequelizeDate('lastSeen'),
  permissions: jsonText<Partial<UserPermissions>>('permissions'),
  bookmarks: jsonText<UserBookmark[]>('bookmarks'),
  extraData: jsonText<UserExtraData>('extraData'),
  createdAt: sequelizeDate('createdAt').notNull(),
  updatedAt: sequelizeDate('updatedAt').notNull()
})
