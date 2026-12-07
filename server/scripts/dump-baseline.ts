/**
 * Regenerates src/db/baseline.sql from a fresh legacy Audiobookshelf database.
 * Usage: bun scripts/dump-baseline.ts <path-to-fresh-absdatabase.sqlite> [out.sql]
 * Schema only (tables, indexes, triggers); rows such as server-settings are not dumped.
 */
import { Database } from 'bun:sqlite'
import { resolve } from 'node:path'

const [input, output = resolve(import.meta.dir, '../src/db/baseline.sql')] = process.argv.slice(2)
if (!input) {
  console.error('usage: bun scripts/dump-baseline.ts <fresh-absdatabase.sqlite> [out.sql]')
  process.exit(1)
}

const db = new Database(input, { readonly: true })
// sqlite_master rowid order is creation order, which is dependency order for a Sequelize sync.
// Tables first, then indexes, then triggers (triggers may reference any table).
const rows = db
  .query<{ type: string; sql: string }, []>(
    `SELECT type, sql FROM sqlite_master
     WHERE name NOT LIKE 'sqlite_%' AND sql IS NOT NULL AND type IN ('table', 'index', 'trigger')
     ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'index' THEN 1 ELSE 2 END, rowid`
  )
  .all()
db.close()

await Bun.write(output, rows.map((r) => `${r.sql};`).join('\n\n') + '\n')
console.log(`wrote ${rows.length} statements to ${output}`)
