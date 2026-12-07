import { sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { jsonText, sequelizeBool, sequelizeDate, uuid } from '../types'
import { users } from './users'

export const apiKeys = sqliteTable('apiKeys', {
  id: uuid('id').primaryKey(),
  name: text('name').notNull(),
  description: text('description'),
  expiresAt: sequelizeDate('expiresAt'),
  lastUsedAt: sequelizeDate('lastUsedAt'),
  isActive: sequelizeBool('isActive').notNull().default(false),
  permissions: jsonText('permissions'),
  createdAt: sequelizeDate('createdAt').notNull(),
  updatedAt: sequelizeDate('updatedAt').notNull(),
  userId: uuid('userId').references(() => users.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
  createdByUserId: uuid('createdByUserId').references(() => users.id, { onDelete: 'set null', onUpdate: 'cascade' })
})
