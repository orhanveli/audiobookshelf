import { sqliteTable, text } from 'drizzle-orm/sqlite-core'
import type { DeviceExtraData } from '../json-types'
import { jsonText, sequelizeDate, uuid } from '../types'
import { users } from './users'

export const devices = sqliteTable('devices', {
  id: uuid('id').primaryKey(),
  deviceId: text('deviceId'),
  clientName: text('clientName'),
  clientVersion: text('clientVersion'),
  ipAddress: text('ipAddress'),
  deviceName: text('deviceName'),
  deviceVersion: text('deviceVersion'),
  extraData: jsonText<DeviceExtraData>('extraData'),
  createdAt: sequelizeDate('createdAt').notNull(),
  updatedAt: sequelizeDate('updatedAt').notNull(),
  userId: uuid('userId').references(() => users.id, { onDelete: 'cascade', onUpdate: 'cascade' })
})
