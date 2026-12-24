import { index, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { sequelizeDate, uuid } from '../types'
import { libraries } from './libraries'

export const authors = sqliteTable(
  'authors',
  {
    id: uuid('id').primaryKey(),
    name: text('name'),
    lastFirst: text('lastFirst'),
    asin: text('asin'),
    description: text('description'),
    imagePath: text('imagePath'),
    createdAt: sequelizeDate('createdAt').notNull(),
    updatedAt: sequelizeDate('updatedAt').notNull(),
    libraryId: uuid('libraryId').references(() => libraries.id, { onDelete: 'cascade', onUpdate: 'cascade' })
  },
  (table) => [
    index('authors_library_id').on(table.libraryId),
    index('authors_name').on(table.name) // COLLATE NOCASE in DB on name
  ]
)
