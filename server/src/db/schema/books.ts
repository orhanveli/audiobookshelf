import { index, real, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import type { AudioFileObject, ChapterObject, EBookFileObject } from '../json-types'
import { jsonText, sequelizeBool, sequelizeDate, uuid } from '../types'

export const books = sqliteTable(
  'books',
  {
    id: uuid('id').primaryKey(),
    title: text('title'),
    titleIgnorePrefix: text('titleIgnorePrefix'),
    subtitle: text('subtitle'),
    publishedYear: text('publishedYear'),
    publishedDate: text('publishedDate'),
    publisher: text('publisher'),
    description: text('description'),
    isbn: text('isbn'),
    asin: text('asin'),
    language: text('language'),
    explicit: sequelizeBool('explicit'),
    abridged: sequelizeBool('abridged'),
    coverPath: text('coverPath'),
    duration: real('duration'),
    narrators: jsonText<string[]>('narrators'),
    audioFiles: jsonText<AudioFileObject[]>('audioFiles'),
    ebookFile: jsonText<EBookFileObject>('ebookFile'),
    chapters: jsonText<ChapterObject[]>('chapters'),
    tags: jsonText<string[]>('tags'),
    genres: jsonText<string[]>('genres'),
    createdAt: sequelizeDate('createdAt').notNull(),
    updatedAt: sequelizeDate('updatedAt').notNull()
  },
  (table) => [
    index('books_duration').on(table.duration),
    index('books_published_year').on(table.publishedYear),
    index('books_title').on(table.title) // COLLATE NOCASE in DB on title
  ]
)
