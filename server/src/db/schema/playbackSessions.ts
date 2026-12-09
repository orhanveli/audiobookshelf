import { integer, real, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import type { PlaybackSessionExtraData } from '../json-types'
import { jsonText, sequelizeDate, uuid } from '../types'
import { devices } from './devices'
import { libraries } from './libraries'
import { users } from './users'

export const playbackSessions = sqliteTable('playbackSessions', {
  id: uuid('id').primaryKey(),
  mediaItemId: uuid('mediaItemId'),
  mediaItemType: text('mediaItemType'),
  displayTitle: text('displayTitle'),
  displayAuthor: text('displayAuthor'),
  duration: real('duration'),
  playMethod: integer('playMethod'),
  mediaPlayer: text('mediaPlayer'),
  startTime: real('startTime'),
  currentTime: real('currentTime'),
  serverVersion: text('serverVersion'),
  coverPath: text('coverPath'),
  timeListening: integer('timeListening'),
  mediaMetadata: jsonText('mediaMetadata'),
  date: text('date'),
  dayOfWeek: text('dayOfWeek'),
  extraData: jsonText<PlaybackSessionExtraData>('extraData'),
  createdAt: sequelizeDate('createdAt').notNull(),
  updatedAt: sequelizeDate('updatedAt').notNull(),
  userId: uuid('userId').references(() => users.id, { onDelete: 'set null', onUpdate: 'cascade' }),
  deviceId: uuid('deviceId').references(() => devices.id, { onDelete: 'set null', onUpdate: 'cascade' }),
  libraryId: uuid('libraryId').references(() => libraries.id, { onDelete: 'set null', onUpdate: 'cascade' })
})
