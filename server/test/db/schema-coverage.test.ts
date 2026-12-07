import { Database } from 'bun:sqlite'
import { describe, expect, test } from 'bun:test'
import { getTableConfig, type SQLiteTable } from 'drizzle-orm/sqlite-core'
import { is } from 'drizzle-orm'
import { SQLiteTable as Table } from 'drizzle-orm/sqlite-core'
import { join } from 'node:path'
import * as schema from '../../src/db/schema'

const sqlite = new Database(join(import.meta.dir, '../fixtures/db-2.38.sqlite'), { readonly: true })

type Col = { name: string; type: string; nn: number; pk: number }
const dbTables = sqlite
  .query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
  .all()
  .map((r) => r.name)
const tables = new Map<string, SQLiteTable>((Object.values(schema).filter((v) => is(v, Table)) as SQLiteTable[]).map((t) => [getTableConfig(t).name, t]))
const info = (name: string) => sqlite.query<Col, []>(`SELECT name, type, "notnull" AS nn, pk FROM pragma_table_info('${name}')`).all()

describe('drizzle schema matches the 2.38 fixture', () => {
  test('covers all 26 tables, no extras', () => {
    expect(dbTables).toHaveLength(26)
    expect([...tables.keys()].sort()).toEqual(dbTables)
  })

  test.each(dbTables)('%s: columns, nullability and primary key', (name) => {
    const config = getTableConfig(tables.get(name)!)
    const cols = info(name)
    expect(config.columns.map((c) => c.name).sort()).toEqual(cols.map((c) => c.name).sort())
    for (const col of cols) {
      const c = config.columns.find((x) => x.name === col.name)!
      expect([col.name, c.notNull]).toEqual([col.name, col.nn === 1 || col.pk > 0])
      expect([col.name, c.primary]).toEqual([col.name, col.pk > 0])
    }
  })

  test.each(dbTables)('%s: Sequelize-typed columns use the matching custom type', (name) => {
    const config = getTableConfig(tables.get(name)!)
    for (const col of info(name)) {
      const c = config.columns.find((x) => x.name === col.name)!
      if (['JSON', 'DATETIME', 'TINYINT(1)'].includes(col.type)) {
        expect([col.name, c.columnType, c.getSQLType()]).toEqual([col.name, 'SQLiteCustomColumn', col.type])
      } else if (col.type === 'UUID') {
        expect([col.name, c.columnType]).toEqual([col.name, 'SQLiteText'])
      } else {
        expect([col.name, c.columnType]).not.toEqual([col.name, 'SQLiteCustomColumn'])
      }
    }
  })

  test.each(dbTables)('%s: foreign keys keep their onDelete/onUpdate', (name) => {
    const expected = sqlite
      .query<{ from: string; table: string; to: string; on_update: string; on_delete: string }, []>(`SELECT "from", "table", "to", on_update, on_delete FROM pragma_foreign_key_list('${name}')`)
      .all()
      .map((f) => `${f.from}->${f.table}.${f.to} del=${f.on_delete} upd=${f.on_update}`)
      .sort()
    const actual = getTableConfig(tables.get(name)!)
      .foreignKeys.map((fk) => {
        const r = fk.reference()
        return `${r.columns.map((c) => c.name)}->${getTableConfig(r.foreignTable).name}.${r.foreignColumns.map((c) => c.name)} del=${(fk.onDelete ?? 'no action').toUpperCase()} upd=${(fk.onUpdate ?? 'no action').toUpperCase()}`
      })
      .sort()
    expect(actual).toEqual(expected)
  })

  test.each(dbTables)('%s: declared indexes exist in the DB', (name) => {
    const inDb = new Set(
      sqlite
        .query<{ name: string }, []>(`SELECT name FROM pragma_index_list('${name}')`)
        .all()
        .map((i) => i.name)
    )
    for (const idx of getTableConfig(tables.get(name)!).indexes) expect(inDb.has(idx.config.name)).toBe(true)
  })
})
