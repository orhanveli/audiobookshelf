import { index, sqliteTable, unique } from 'drizzle-orm/sqlite-core'
import { sequelizeDate, uuid } from '../types'
import { authors } from './authors'
import { books } from './books'

export const bookAuthors = sqliteTable(
  'bookAuthors',
  {
    id: uuid('id').primaryKey(),
    createdAt: sequelizeDate('createdAt').notNull(),
    bookId: uuid('bookId').references(() => books.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    authorId: uuid('authorId').references(() => authors.id, { onDelete: 'cascade', onUpdate: 'cascade' })
  },
  (table) => [index('bookAuthor_authorId').on(table.authorId), unique().on(table.bookId, table.authorId)]
)
