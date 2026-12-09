import { integer, real, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { sequelizeBool, sequelizeDate, uuid } from '../types'
import { feeds } from './feeds'

export const feedEpisodes = sqliteTable('feedEpisodes', {
  id: uuid('id').primaryKey(),
  title: text('title'),
  author: text('author'),
  description: text('description'),
  siteURL: text('siteURL'),
  enclosureURL: text('enclosureURL'),
  enclosureType: text('enclosureType'),
  enclosureSize: integer('enclosureSize'),
  pubDate: text('pubDate'),
  season: text('season'),
  episode: text('episode'),
  episodeType: text('episodeType'),
  duration: real('duration'),
  filePath: text('filePath'),
  explicit: sequelizeBool('explicit'),
  createdAt: sequelizeDate('createdAt').notNull(),
  updatedAt: sequelizeDate('updatedAt').notNull(),
  feedId: uuid('feedId').references(() => feeds.id, { onDelete: 'cascade', onUpdate: 'cascade' })
})
