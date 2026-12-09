import { index, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core'
import { sequelizeDate, uuid } from '../types'
import { libraries } from './libraries'

export const series = sqliteTable(
  'series',
  {
    id: uuid('id').primaryKey(),
    name: text('name'),
    nameIgnorePrefix: text('nameIgnorePrefix'),
    description: text('description'),
    createdAt: sequelizeDate('createdAt').notNull(),
    updatedAt: sequelizeDate('updatedAt').notNull(),
    libraryId: uuid('libraryId').references(() => libraries.id, { onDelete: 'cascade', onUpdate: 'cascade' })
  },
  (table) => [
    index('series_library_id').on(table.libraryId),
    uniqueIndex('unique_series_name_per_library').on(table.name, table.libraryId),
    index('series_name').on(table.name) // COLLATE NOCASE in DB on name
  ]
)
