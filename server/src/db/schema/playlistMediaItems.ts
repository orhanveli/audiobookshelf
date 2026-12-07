import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { sequelizeDate, uuid } from '../types'
import { playlists } from './playlists'

export const playlistMediaItems = sqliteTable('playlistMediaItems', {
  id: uuid('id').primaryKey(),
  mediaItemId: uuid('mediaItemId'),
  mediaItemType: text('mediaItemType'),
  order: integer('order'),
  createdAt: sequelizeDate('createdAt').notNull(),
  playlistId: uuid('playlistId').references(() => playlists.id, { onDelete: 'cascade', onUpdate: 'cascade' })
})
