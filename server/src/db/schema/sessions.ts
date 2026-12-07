import { sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { sequelizeDate, uuid } from '../types'
import { users } from './users'

export const sessions = sqliteTable('sessions', {
  id: uuid('id').primaryKey(),
  ipAddress: text('ipAddress'),
  userAgent: text('userAgent'),
  refreshToken: text('refreshToken').notNull(),
  expiresAt: sequelizeDate('expiresAt').notNull(),
  lastRefreshToken: text('lastRefreshToken'),
  lastRefreshTokenExpiresAt: sequelizeDate('lastRefreshTokenExpiresAt'),
  createdAt: sequelizeDate('createdAt').notNull(),
  updatedAt: sequelizeDate('updatedAt').notNull(),
  userId: uuid('userId')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade', onUpdate: 'cascade' })
})
