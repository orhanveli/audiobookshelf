import { Database } from 'bun:sqlite'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import type { AppConfig } from '../config'
import { logger } from '../lib/logger'

// Same allow-list and order as legacy/server/Database.js connect().
const PRAGMAS = ['mmap_size', 'cache_size', 'temp_store'] as const
// Legacy interpolates the raw env value into the statement; we only accept a bare number/keyword
// so a stray `;` in the env can never run a second statement.
const PRAGMA_VALUE = /^-?[A-Za-z0-9_]+$/

export function openSqlite(cfg: AppConfig): Database {
  // Must run before the first Database is created; no-op off macOS. Only set when configured.
  if (cfg.sqliteCustomLibPath) Database.setCustomSQLite(cfg.sqliteCustomLibPath)

  mkdirSync(dirname(cfg.dbPath), { recursive: true })
  const db = new Database(cfg.dbPath, { create: true })

  // Legacy never sets sequelize `foreignKeys: false`, and Sequelize's sqlite connection manager
  // runs `PRAGMA FOREIGN_KEYS=ON` on every connection (sequelize/lib/dialects/sqlite/connection-manager.js),
  // so foreign keys are enforced in legacy.
  db.run('PRAGMA foreign_keys = ON')

  // node-sqlite3's default: a statement waits up to 1 s for another connection's lock (a backup's snapshot). Bun's default is 0,
  // where a write fails at once with `database is locked`. The wait blocks this thread.
  db.run('PRAGMA busy_timeout = 1000')

  for (const name of PRAGMAS) {
    const value = cfg.sqlitePragmas[name]
    if (value === undefined) continue
    try {
      if (!PRAGMA_VALUE.test(value)) throw new Error(`invalid value "${value}"`)
      db.run(`PRAGMA ${name} = ${value}`)
    } catch (error) {
      // Like legacy: a bad pragma is logged, never fatal.
      logger.error(`[Database] Failed to set SQLite pragma ${name}`, error)
    }
  }

  if (cfg.nusqlite3Path) {
    try {
      db.loadExtension(cfg.nusqlite3Path)
    } catch (error) {
      // Legacy treats a failed extension load as a failed connection.
      db.close()
      throw new Error(`Failed to load SQLite extension ${cfg.nusqlite3Path}`, { cause: error })
    }
  }

  return db
}
