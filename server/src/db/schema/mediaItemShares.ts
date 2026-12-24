import { sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { jsonText, sequelizeBool, sequelizeDate, uuid } from '../types'
import { users } from './users'

export const mediaItemShares = sqliteTable('mediaItemShares', {
  id: uuid('id').primaryKey(),
  mediaItemId: uuid('mediaItemId'),
  mediaItemType: text('mediaItemType'),
  slug: text('slug'),
  pash: text('pash'),
  expiresAt: sequelizeDate('expiresAt'),
  extraData: jsonText('extraData'),
  isDownloadable: sequelizeBool('isDownloadable'),
  createdAt: sequelizeDate('createdAt').notNull(),
  updatedAt: sequelizeDate('updatedAt').notNull(),
  userId: uuid('userId').references(() => users.id, { onDelete: 'set null', onUpdate: 'cascade' })
})
