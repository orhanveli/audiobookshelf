import { sqliteTable, text } from 'drizzle-orm/sqlite-core'
import type { SettingsValue } from '../json-types'
import { jsonText, sequelizeDate } from '../types'

export const settings = sqliteTable('settings', {
  key: text('key').primaryKey(),
  value: jsonText<SettingsValue>('value'),
  createdAt: sequelizeDate('createdAt').notNull(),
  updatedAt: sequelizeDate('updatedAt').notNull()
})
