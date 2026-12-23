import { Database } from 'bun:sqlite'
import { createDb } from '../db'
import { assertSchemaVersion, SchemaVersionError, stampVersion } from '../db/schema-version'
import { logger } from '../lib/logger'

type Schema = 'main' | 'restore'

const quote = (name: string) => `"${name.replaceAll('"', '""')}"`
const names = (rows: { name: string }[]) => rows.map((r) => r.name)
/** SQLite names ignore case. */
const lowerSet = (list: string[]) => new Set(list.map((name) => name.toLowerCase()))

/** Every table but the statistics, which `ANALYZE` rebuilds. */
const tablesOf = (sqlite: Database, schema: Schema) =>
  names(sqlite.query<{ name: string }, []>(`SELECT name FROM ${schema}.sqlite_master WHERE type = 'table'`).all()).filter((name) => !name.startsWith('sqlite_stat'))
const columnsOf = (sqlite: Database, schema: Schema, table: string) => names(sqlite.query<{ name: string }, []>(`PRAGMA ${schema}.table_info(${quote(table)})`).all())

/** Table, rowid and parent table of every violation. */
const foreignKeyViolations = (sqlite: Database, schema: Schema) =>
  sqlite
    .query(`PRAGMA ${schema}.foreign_key_check`)
    .values()
    .map(([table, rowid, parent]) => `${table} row ${rowid}: no ${parent}`)

const failed = (detail: string) => new Error(`Restore check failed: ${detail}`)

function checkIntegrity(sqlite: Database, schema: Schema): void {
  const lines = sqlite.query<{ integrity_check: string }, []>(`PRAGMA ${schema}.integrity_check(5)`).all().map((r) => r.integrity_check)
  if (lines.join() !== 'ok') throw failed(lines.join(', '))
}

const LIVE_DAMAGED =
  'Nothing was changed: the live database of this server is damaged, not the backup. To recover, stop the server and rename absdatabase.sqlite in the config folder, and absdatabase.sqlite-journal, absdatabase.sqlite-wal and absdatabase.sqlite-shm if they are there. Keep the renamed files. Then put the absdatabase.sqlite from the backup (a zip file) in the config folder and start the server.'

const isDamaged = (sqlite: Database) => {
  try {
    checkIntegrity(sqlite, 'main')
    return false
  } catch {
    return true
  }
}

/**
 * Replaces every row of the open database with the backup's (P3-R9 (a)): no service has to swap its handle. Synchronous, so no
 * request interleaves, and all or nothing: when it throws, the live database is as before. Everything that can be checked is
 * checked before the transaction. The caller runs `ANALYZE`: a failure there is one after the commit.
 */
export function restoreDbFrom(sqlite: Database, backupDbPath: string, serverVersion: string): void {
  const backup = new Database(backupDbPath, { readonly: true })
  try {
    assertSchemaVersion(backup, serverVersion)
    // An empty database passes that gate; restoring it would empty this one.
    if (!tablesOf(backup, 'main').length) throw new SchemaVersionError('The backup database is empty.', null)
  } finally {
    backup.close()
  }

  // SQLite ignores this pragma inside a transaction.
  sqlite.run('PRAGMA foreign_keys = OFF')
  try {
    sqlite.run('ATTACH ? AS restore', [backupDbPath])
    try {
      checkIntegrity(sqlite, 'restore')
      // A backup's own violations are kept, as legacy's file swap keeps them.
      const violations = new Set(foreignKeyViolations(sqlite, 'restore'))
      try {
        copyRestore(sqlite, serverVersion, violations)
      } catch (error) {
        // Only here: the backup has passed its own checks. Rows cannot be copied into a damaged file; legacy replaces it.
        throw isDamaged(sqlite) ? new Error(LIVE_DAMAGED, { cause: error }) : error
      }
    } finally {
      try {
        sqlite.run('DETACH restore')
      } catch (error) {
        logger.error('[BackupManager] Failed to detach the backup database', error)
      }
    }
  } finally {
    sqlite.run('PRAGMA foreign_keys = ON')
  }
}

/** `violations`: the backup's own, which are no reason to refuse. */
function copyRestore(sqlite: Database, serverVersion: string, violations: Set<string>): void {
  const tables = tablesOf(sqlite, 'main')
  const backupTables = lowerSet(tablesOf(sqlite, 'restore'))
  // Legacy's list of executed migrations is not missed: legacy makes the table when it is not there, and runs none up to the DB's version.
  const unknown = tablesOf(sqlite, 'restore').filter((table) => table !== 'SequelizeMeta' && !lowerSet(tables).has(table.toLowerCase()))

  const clear = (table: string) => sqlite.run(`DELETE FROM main.${quote(table)}`)
  const fill = (table: string) => {
    if (!backupTables.has(table.toLowerCase())) return
    const columns = columnsOf(sqlite, 'main', table)
    const backupColumns = columnsOf(sqlite, 'restore', table)
    unknown.push(...backupColumns.filter((column) => !lowerSet(columns).has(column.toLowerCase())).map((column) => `${table}.${column}`))
    // The rowid too: queries without ORDER BY answer in its order, and the foreign key check names rows by it.
    const list = ['rowid', ...columns.filter((column) => lowerSet(backupColumns).has(column.toLowerCase())).map(quote)].join(', ')
    sqlite.run(`INSERT INTO main.${quote(table)} (${list}) SELECT ${list} FROM restore.${quote(table)} ORDER BY rowid`)
  }
  // `libraryItems` is cleared first and filled last, so the `bookAuthors` triggers find no row to change.
  const others = tables.filter((table) => table !== 'libraryItems' && table !== 'sqlite_sequence')
  const items = tables.filter((table) => table === 'libraryItems')
  // Filling the other tables writes the counters.
  const counters = tables.filter((table) => table === 'sqlite_sequence')

  createDb(sqlite).transaction(
    () => {
      for (const table of [...items, ...others]) clear(table)
      for (const table of [...others, ...items]) fill(table)
      for (const table of counters) {
        clear(table)
        fill(table)
      }
      checkIntegrity(sqlite, 'main')
      const added = foreignKeyViolations(sqlite, 'main').filter((line) => !violations.has(line))
      if (added.length) throw failed(`the copy adds foreign key violations: ${added.slice(0, 5).join(', ')}`)
      stampVersion(sqlite, serverVersion)
    },
    { behavior: 'immediate' }
  )
  if (unknown.length) logger.warn(`[BackupManager] Not restored, unknown to this server: ${unknown.join(', ')}`)
}
