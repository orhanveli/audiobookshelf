import { integer, sqliteTable, unique } from 'drizzle-orm/sqlite-core'
import { sequelizeDate, uuid } from '../types'
import { books } from './books'
import { collections } from './collections'

export const collectionBooks = sqliteTable(
  'collectionBooks',
  {
    id: uuid('id').primaryKey(),
    order: integer('order'),
    createdAt: sequelizeDate('createdAt').notNull(),
    bookId: uuid('bookId').references(() => books.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    collectionId: uuid('collectionId').references(() => collections.id, { onDelete: 'cascade', onUpdate: 'cascade' })
  },
  (table) => [unique().on(table.bookId, table.collectionId)]
)
