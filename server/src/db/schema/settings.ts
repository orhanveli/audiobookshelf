import { sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { jsonText, sequelizeDate } from '../types'

export const settings = sqliteTable('settings', {
  key: text('key').primaryKey(),
  value: jsonText('value'),
  createdAt: sequelizeDate('createdAt').notNull(),
  updatedAt: sequelizeDate('updatedAt').notNull()
})
