import { sqliteTable, text } from 'drizzle-orm/sqlite-core'

export const migrationsMeta = sqliteTable('migrationsMeta', {
  key: text('key').notNull(),
  value: text('value').notNull()
})
