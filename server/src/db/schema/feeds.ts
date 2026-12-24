import { sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { sequelizeBool, sequelizeDate, uuid } from '../types'
import { users } from './users'

export const feeds = sqliteTable('feeds', {
  id: uuid('id').primaryKey(),
  slug: text('slug'),
  entityType: text('entityType'),
  entityId: uuid('entityId'),
  entityUpdatedAt: sequelizeDate('entityUpdatedAt'),
  serverAddress: text('serverAddress'),
  feedURL: text('feedURL'),
  imageURL: text('imageURL'),
  siteURL: text('siteURL'),
  title: text('title'),
  description: text('description'),
  author: text('author'),
  podcastType: text('podcastType'),
  language: text('language'),
  ownerName: text('ownerName'),
  ownerEmail: text('ownerEmail'),
  explicit: sequelizeBool('explicit'),
  preventIndexing: sequelizeBool('preventIndexing'),
  coverPath: text('coverPath'),
  createdAt: sequelizeDate('createdAt').notNull(),
  updatedAt: sequelizeDate('updatedAt').notNull(),
  userId: uuid('userId').references(() => users.id, { onDelete: 'set null', onUpdate: 'cascade' })
})
