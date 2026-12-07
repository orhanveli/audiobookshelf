import { Database } from 'bun:sqlite'
import { describe, expect, test } from 'bun:test'
import { getTableConfig, type SQLiteTable } from 'drizzle-orm/sqlite-core'
import { is } from 'drizzle-orm'
import { SQLiteTable as Table } from 'drizzle-orm/sqlite-core'
import { join } from 'node:path'
import * as schema from '../../src/db/schema'

const sqlite = new Database(join(import.meta.dir, '../fixtures/db-2.38.sqlite'), { readonly: true })

type Col = { name: string; type: string; nn: number; pk: number; dflt: string | null }
const dbTables = sqlite
  .query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
  .all()
  .map((r) => r.name)
const tables = new Map<string, SQLiteTable>((Object.values(schema).filter((v) => is(v, Table)) as SQLiteTable[]).map((t) => [getTableConfig(t).name, t]))
const info = (name: string) => sqlite.query<Col, []>(`SELECT name, type, "notnull" AS nn, pk, dflt_value AS dflt FROM pragma_table_info('${name}')`).all()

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

  // DEFAULT clauses: the DB stores the SQL text; map it to the JS value the column should declare.
  const expectedDefault = (col: Col): unknown => {
    if (col.dflt === null) return undefined
    const quoted = /^'(.*)'$/.exec(col.dflt)
    if (quoted) return quoted[1]
    if (/^-?\d+(\.\d+)?$/.test(col.dflt)) return col.type === 'TINYINT(1)' ? Number(col.dflt) !== 0 : Number(col.dflt)
    return col.dflt
  }

  test.each(dbTables)('%s: column defaults match the DB DEFAULT clauses, both ways', (name) => {
    const config = getTableConfig(tables.get(name)!)
    for (const col of info(name)) {
      const c = config.columns.find((x) => x.name === col.name)!
      expect([col.name, c.hasDefault ? c.default : undefined]).toEqual([col.name, expectedDefault(col)])
    }
  })

  // Explicit indexes (CREATE INDEX, origin 'c') are matched by name; UNIQUE constraints (origin 'u') have generated
  // names, so they are matched by their column list. Primary keys are covered by the column test.
  const indexColumns = (index: string) =>
    sqlite
      .query<{ name: string }, []>(`SELECT name FROM pragma_index_xinfo('${index}') WHERE key = 1 ORDER BY seqno`)
      .all()
      .map((c) => c.name)
  const dbIndexes = (name: string, origin: 'c' | 'u') =>
    sqlite
      .query<{ name: string; unique: number }, []>(`SELECT name, "unique" FROM pragma_index_list('${name}') WHERE origin = '${origin}'`)
      .all()

  test.each(dbTables)('%s: explicit indexes match the DB, both ways, with the same columns', (name) => {
    const expected = dbIndexes(name, 'c').map((i) => `${i.name} unique=${i.unique === 1} (${indexColumns(i.name).join(', ')})`)
    const actual = getTableConfig(tables.get(name)!).indexes.map(
      (i) => `${i.config.name} unique=${i.config.unique} (${i.config.columns.map((c) => (c as { name: string }).name).join(', ')})`
    )
    expect(actual.sort()).toEqual(expected.sort())
  })

  // Drizzle's index builder cannot express COLLATE (index().on() takes columns only), so the schema files carry only
  // comments and this test is the guard: the DB's NOCASE index columns must be exactly this list, which mirrors the
  // `COLLATE NOCASE in DB on <column>` comments in src/db/schema. A new or dropped NOCASE column fails here.
  const NOCASE_INDEX_COLUMNS = [
    'authors_name.name',
    'books_title.title',
    'library_items_library_id_media_type_author_names_first_last.authorNamesFirstLast',
    'library_items_library_id_media_type_author_names_last_first.authorNamesLastFirst',
    'library_items_library_id_media_type_title.title',
    'library_items_library_id_media_type_title_ignore_prefix.titleIgnorePrefix',
    'series_name.name'
  ]
  test('index collations: NOCASE columns match the documented list, both ways', () => {
    const actual = dbTables.flatMap((name) =>
      dbIndexes(name, 'c').flatMap((i) =>
        sqlite
          .query<{ name: string }, []>(`SELECT name FROM pragma_index_xinfo('${i.name}') WHERE key = 1 AND coll = 'NOCASE'`)
          .all()
          .map((c) => `${i.name}.${c.name}`)
      )
    )
    expect(actual.sort()).toEqual([...NOCASE_INDEX_COLUMNS].sort())
  })

  test.each(dbTables)('%s: UNIQUE constraints match the DB, both ways, with the same columns', (name) => {
    const expected = dbIndexes(name, 'u').map((i) => indexColumns(i.name).join(', '))
    const actual = getTableConfig(tables.get(name)!).uniqueConstraints.map((u) => u.columns.map((c) => c.name).join(', '))
    expect(actual.sort()).toEqual(expected.sort())
  })
})
