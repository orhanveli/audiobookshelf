import type { Database } from 'bun:sqlite'

/** Every row of every table in rowid order; not the statistics, which `ANALYZE` rebuilds. */
export function dumpDb(db: Database): Record<string, unknown[]> {
  const tables = db.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_stat%' ORDER BY name").all()
  return Object.fromEntries(tables.map(({ name }) => [name, db.query(`SELECT * FROM "${name}" ORDER BY rowid`).all()]))
}
