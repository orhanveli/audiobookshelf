import { Database } from 'bun:sqlite'
import { drizzle } from 'drizzle-orm/bun-sqlite'
import * as schema from '../drizzle/schema'
import * as relations from '../drizzle/relations'

// Dev-only (macOS system SQLite has no extension loading). Must run before the first Database is opened.
const customSqlite = process.env.SQLITE_CUSTOM_LIB_PATH
if (customSqlite) Database.setCustomSQLite(customSqlite)
console.error(`[db] setCustomSQLite ${customSqlite ? `called (${customSqlite})` : 'NOT called'}`)

export const sqlite = new Database(process.env.SPIKE_DB ?? `${import.meta.dir}/../data/spike.sqlite`)
const ext = process.env.NUSQLITE3_PATH
if (ext) sqlite.loadExtension(ext)
export const db = drizzle({ client: sqlite, schema: { ...schema, ...relations } })
