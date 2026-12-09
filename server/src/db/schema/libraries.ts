import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import type { LibrarySettings } from '../json-types'
import { jsonText, sequelizeDate, uuid } from '../types'

export const libraries = sqliteTable('libraries', {
  id: uuid('id').primaryKey(),
  name: text('name'),
  displayOrder: integer('displayOrder'),
  icon: text('icon'),
  mediaType: text('mediaType'),
  provider: text('provider'),
  lastScan: sequelizeDate('lastScan'),
  lastScanVersion: text('lastScanVersion'),
  settings: jsonText<LibrarySettings>('settings'),
  extraData: jsonText('extraData'),
  createdAt: sequelizeDate('createdAt').notNull(),
  updatedAt: sequelizeDate('updatedAt').notNull()
})
