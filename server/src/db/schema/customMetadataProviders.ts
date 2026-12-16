import { sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { jsonText, sequelizeDate, uuid } from '../types'

export const customMetadataProviders = sqliteTable('customMetadataProviders', {
  id: uuid('id').primaryKey(),
  name: text('name'),
  mediaType: text('mediaType'),
  url: text('url'),
  authHeaderValue: text('authHeaderValue'),
  extraData: jsonText('extraData'),
  createdAt: sequelizeDate('createdAt').notNull(),
  updatedAt: sequelizeDate('updatedAt').notNull()
})
