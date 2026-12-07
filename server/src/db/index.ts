import type { Database } from 'bun:sqlite'
import { drizzle, type BunSQLiteDatabase } from 'drizzle-orm/bun-sqlite'
import * as schema from './schema'

export { schema }
export type Db = BunSQLiteDatabase<typeof schema>

export const createDb = (sqlite: Database): Db => drizzle({ client: sqlite, schema })
