import { index, sqliteTable, text, unique } from 'drizzle-orm/sqlite-core'
import { sequelizeDate, uuid } from '../types'
import { books } from './books'
import { series } from './series'

export const bookSeries = sqliteTable(
  'bookSeries',
  {
    id: uuid('id').primaryKey(),
    sequence: text('sequence'),
    createdAt: sequelizeDate('createdAt').notNull(),
    bookId: uuid('bookId').references(() => books.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    seriesId: uuid('seriesId').references(() => series.id, { onDelete: 'cascade', onUpdate: 'cascade' })
  },
  (table) => [index('book_series_series_book').on(table.seriesId, table.bookId), index('bookSeries_seriesId').on(table.seriesId), unique().on(table.bookId, table.seriesId)]
)
