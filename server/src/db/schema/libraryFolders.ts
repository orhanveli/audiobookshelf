import { sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { sequelizeDate, uuid } from '../types'
import { libraries } from './libraries'

export const libraryFolders = sqliteTable('libraryFolders', {
  id: uuid('id').primaryKey(),
  path: text('path'),
  createdAt: sequelizeDate('createdAt').notNull(),
  updatedAt: sequelizeDate('updatedAt').notNull(),
  libraryId: uuid('libraryId').references(() => libraries.id, { onDelete: 'cascade', onUpdate: 'cascade' })
})
