import { index, real, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import type { MediaProgressExtraData } from '../json-types'
import { jsonText, sequelizeBool, sequelizeDate, uuid } from '../types'
import { users } from './users'

export const mediaProgresses = sqliteTable(
  'mediaProgresses',
  {
    id: uuid('id').primaryKey(),
    mediaItemId: uuid('mediaItemId'),
    mediaItemType: text('mediaItemType'),
    duration: real('duration'),
    currentTime: real('currentTime'),
    isFinished: sequelizeBool('isFinished'),
    hideFromContinueListening: sequelizeBool('hideFromContinueListening'),
    ebookLocation: text('ebookLocation'),
    ebookProgress: real('ebookProgress'),
    finishedAt: sequelizeDate('finishedAt'),
    extraData: jsonText<MediaProgressExtraData>('extraData'),
    podcastId: uuid('podcastId'),
    createdAt: sequelizeDate('createdAt').notNull(),
    updatedAt: sequelizeDate('updatedAt').notNull(),
    userId: uuid('userId').references(() => users.id, { onDelete: 'cascade', onUpdate: 'cascade' })
  },
  (table) => [index('media_progresses_user_item_finished_time').on(table.userId, table.mediaItemId, table.isFinished, table.currentTime), index('media_progresses_updated_at').on(table.updatedAt)]
)
