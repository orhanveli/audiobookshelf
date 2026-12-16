import { sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { sequelizeDate, uuid } from '../types'
import { libraries } from './libraries'

export const collections = sqliteTable('collections', {
  id: uuid('id').primaryKey(),
  name: text('name'),
  description: text('description'),
  createdAt: sequelizeDate('createdAt').notNull(),
  updatedAt: sequelizeDate('updatedAt').notNull(),
  libraryId: uuid('libraryId').references(() => libraries.id, { onDelete: 'set null', onUpdate: 'cascade' })
})
