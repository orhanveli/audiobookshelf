import { index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import type { LibraryFileObject, LibraryItemExtraData } from '../json-types'
import { jsonText, sequelizeBool, sequelizeDate, uuid } from '../types'
import { libraries } from './libraries'
import { libraryFolders } from './libraryFolders'

export const libraryItems = sqliteTable(
  'libraryItems',
  {
    id: uuid('id').primaryKey(),
    ino: text('ino'),
    path: text('path'),
    relPath: text('relPath'),
    mediaId: uuid('mediaId'),
    mediaType: text('mediaType'),
    isFile: sequelizeBool('isFile'),
    isMissing: sequelizeBool('isMissing'),
    isInvalid: sequelizeBool('isInvalid'),
    mtime: sequelizeDate('mtime'),
    ctime: sequelizeDate('ctime'),
    birthtime: sequelizeDate('birthtime'),
    size: integer('size'),
    lastScan: sequelizeDate('lastScan'),
    lastScanVersion: text('lastScanVersion'),
    libraryFiles: jsonText<LibraryFileObject[]>('libraryFiles'),
    extraData: jsonText<LibraryItemExtraData>('extraData'),
    title: text('title'),
    titleIgnorePrefix: text('titleIgnorePrefix'),
    authorNamesFirstLast: text('authorNamesFirstLast'),
    authorNamesLastFirst: text('authorNamesLastFirst'),
    createdAt: sequelizeDate('createdAt').notNull(),
    updatedAt: sequelizeDate('updatedAt').notNull(),
    libraryId: uuid('libraryId').references(() => libraries.id, { onDelete: 'set null', onUpdate: 'cascade' }),
    libraryFolderId: uuid('libraryFolderId').references(() => libraryFolders.id, { onDelete: 'set null', onUpdate: 'cascade' })
  },
  (table) => [
    index('library_items_mtime').on(table.mtime),
    index('library_items_birthtime').on(table.birthtime),
    index('library_items_library_id_media_id_media_type').on(table.libraryId, table.mediaId, table.mediaType),
    index('library_items_library_id_media_type_author_names_last_first').on(table.libraryId, table.mediaType, table.authorNamesLastFirst), // COLLATE NOCASE in DB on authorNamesLastFirst
    index('library_items_library_id_media_type_author_names_first_last').on(table.libraryId, table.mediaType, table.authorNamesFirstLast), // COLLATE NOCASE in DB on authorNamesFirstLast
    index('library_items_library_id_media_type_title_ignore_prefix').on(table.libraryId, table.mediaType, table.titleIgnorePrefix), // COLLATE NOCASE in DB on titleIgnorePrefix
    index('library_items_library_id_media_type_title').on(table.libraryId, table.mediaType, table.title), // COLLATE NOCASE in DB on title
    index('library_items_library_id_media_type_created_at').on(table.libraryId, table.mediaType, table.createdAt),
    index('library_items_library_id_media_type_size').on(table.libraryId, table.mediaType, table.size),
    index('library_items_library_id_media_type').on(table.libraryId, table.mediaType),
    index('library_items_media_id').on(table.mediaId),
    index('library_items_created_at').on(table.createdAt)
  ]
)
