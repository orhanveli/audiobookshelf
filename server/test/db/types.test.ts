import { Database } from 'bun:sqlite'
import { describe, expect, test } from 'bun:test'
import { gt } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/bun-sqlite'
import { sqliteTable } from 'drizzle-orm/sqlite-core'
import { jsonText, parseSequelizeBool, sequelizeBool, sequelizeDate, uuid } from '../../src/db/types'

// Same declared types as the legacy DDL, so SQLite gives the columns the same (NUMERIC) affinity.
const t = sqliteTable('t', {
  id: uuid('id').primaryKey(),
  at: sequelizeDate('at'),
  flag: sequelizeBool('flag'),
  data: jsonText<unknown>('data')
})

function setup() {
  const sqlite = new Database(':memory:')
  sqlite.run('CREATE TABLE t (id UUID PRIMARY KEY, at DATETIME, flag TINYINT(1), data JSON)')
  return { sqlite, db: drizzle({ client: sqlite }) }
}
const rawAt = (sqlite: Database) => sqlite.query<{ at: unknown }, []>('SELECT at FROM t').get()!.at

describe('sequelizeDate', () => {
  test('writes the Sequelize format and reads it back to the same instant', async () => {
    const { sqlite, db } = setup()
    const date = new Date('2026-12-07T10:11:53.046Z')
    await db.insert(t).values({ id: 'a', at: date })
    expect(rawAt(sqlite)).toBe('2026-12-07 10:11:53.046 +00:00')
    expect((await db.select().from(t))[0]!.at!.getTime()).toBe(date.getTime())
  })

  test('an Invalid Date is written as the text Sequelize (moment) writes, and reads back as an Invalid Date', async () => {
    const { sqlite, db } = setup()
    await db.insert(t).values({ id: 'a', at: new Date('4102444800000') })
    expect(rawAt(sqlite)).toBe('Invalid date')
    expect(Number.isNaN((await db.select().from(t))[0]!.at!.valueOf())).toBe(true)
  })

  test('null passes through both ways', async () => {
    const { sqlite, db } = setup()
    await db.insert(t).values({ id: 'a', at: null })
    expect(rawAt(sqlite)).toBeNull()
    expect((await db.select().from(t))[0]!.at).toBeNull()
  })

  test.each([
    ['2026-12-07 10:11:53.046 +00:00', '2026-12-07T10:11:53.046Z'],
    ['2026-12-07 10:11:53.046', '2026-12-07T10:11:53.046Z'], // no offset: Sequelize appends +00:00
    ['2026-12-07 10:11:53 +00:00', '2026-12-07T10:11:53.000Z'],
    ['2026-12-07T10:11:53.046Z', '2026-12-07T10:11:53.046Z'],
    ['2026-12-07 12:11:53.046 +02:00', '2026-12-07T10:11:53.046Z']
  ])('reads %s', async (stored, iso) => {
    const { sqlite, db } = setup()
    sqlite.run('INSERT INTO t (id, at) VALUES (?, ?)', ['a', stored])
    expect((await db.select().from(t))[0]!.at!.toISOString()).toBe(iso)
  })

  test('reads an epoch-ms number', async () => {
    const { sqlite, db } = setup()
    sqlite.run('INSERT INTO t (id, at) VALUES (?, ?)', ['a', 1796638313046])
    expect((await db.select().from(t))[0]!.at!.getTime()).toBe(1796638313046)
  })

  test('a Date used in a where clause is encoded in the stored format, so comparisons order correctly', async () => {
    const { db } = setup()
    await db.insert(t).values([
      { id: 'a', at: new Date('2026-01-01T00:00:00.000Z') },
      { id: 'b', at: new Date('2026-06-01T00:00:00.000Z') }
    ])
    const rows = await db
      .select()
      .from(t)
      .where(gt(t.at, new Date('2026-03-01T00:00:00.000Z')))
    expect(rows.map((r) => r.id)).toEqual(['b'])
  })
})

describe('sequelizeBool', () => {
  test('writes 1/0 and reads them back', async () => {
    const { sqlite, db } = setup()
    await db.insert(t).values([
      { id: 'a', flag: true },
      { id: 'b', flag: false }
    ])
    expect(sqlite.query('SELECT flag FROM t ORDER BY id').all()).toEqual([{ flag: 1 }, { flag: 0 }])
    expect((await db.select().from(t).orderBy(t.id)).map((r) => r.flag)).toEqual([true, false])
  })

  // What Sequelize 6.35.2 writes for a BOOLEAN on SQLite (probe against legacy/node_modules: create, raw SELECT, reload):
  // the sanitizer first ('true'/'false' and a 1-byte Buffer become booleans), then booleans as 1/0, any other scalar as itself
  // (the TINYINT column's affinity turns '0'/'1' into integers), a Date as its epoch ms, a longer Buffer as a blob, objects as text.
  test.each<[string, unknown, unknown, string, unknown]>([
    ['true', true, 1, 'integer', true],
    ['false', false, 0, 'integer', false],
    ['text "0"', '0', 0, 'integer', false],
    ['text "1"', '1', 1, 'integer', true],
    ['text "true"', 'true', 1, 'integer', true],
    ['text "false"', 'false', 0, 'integer', false],
    ['a 1-byte Buffer [1]', Buffer.from([1]), 1, 'integer', true],
    ['a 1-byte Buffer [0]', Buffer.from([0]), 0, 'integer', false],
    ['a longer Buffer', Buffer.from([1, 0]), new Uint8Array([1, 0]), 'blob', new Uint8Array([1, 0])],
    ['the epoch Date', new Date(0), 0, 'integer', false],
    ['a Date', new Date(1797169063228), 1797169063228, 'integer', 1797169063228],
    ['text "yes"', 'yes', 'yes', 'text', 'yes'],
    ['text "FALSE"', 'FALSE', 'FALSE', 'text', 'FALSE'],
    ['empty text', '', '', 'text', ''],
    ['integer 2', 2, 2, 'integer', 2],
    ['an object', {}, '[object Object]', 'text', '[object Object]'],
    ['an array', [0], '[object Object]', 'text', '[object Object]']
  ])('writes %s like Sequelize', async (_label, value, raw, type, readBack) => {
    const { sqlite, db } = setup()
    await db.insert(t).values({ id: 'a', flag: value as boolean })
    expect(sqlite.query('SELECT flag, typeof(flag) AS type FROM t').get()).toEqual({ flag: raw, type })
    expect((await db.select().from(t))[0]!.flag).toEqual(readBack as boolean)
  })

  test('null stays null', async () => {
    const { db } = setup()
    await db.insert(t).values({ id: 'a', flag: null })
    expect((await db.select().from(t))[0]!.flag).toBeNull()
  })

  // Sequelize BOOLEAN.parse (_sanitize): 'true'/'false' text and 1/0 become booleans, a 1-byte Buffer is unwrapped
  // first, and anything else is returned unchanged (no coercion).
  test.each<[string, unknown, unknown]>([
    ['text "true"', 'true', true],
    ['text "false"', 'false', false],
    ['integer 1', 1, true],
    ['integer 0', 0, false],
    ['text "1" (not coerced by Sequelize)', '1', '1'],
    ['text "0" (not coerced by Sequelize)', '0', '0'],
    ['text "TRUE" (case sensitive)', 'TRUE', 'TRUE'],
    ['integer 2', 2, 2],
    ['integer -1', -1, -1],
    ['real 0.5', 0.5, 0.5],
    ['empty text', '', '']
  ])('reads %s like Sequelize', async (_label, stored, expected) => {
    const { sqlite, db } = setup()
    // A column with no declared type keeps what was stored (no NUMERIC affinity turning '1' into 1).
    sqlite.run('CREATE TABLE raw (id TEXT PRIMARY KEY, flag)')
    sqlite.run('INSERT INTO raw (id, flag) VALUES (?, ?)', ['a', stored as string | number])
    const rawTable = sqliteTable('raw', { id: uuid('id').primaryKey(), flag: sequelizeBool('flag') })
    expect((await db.select().from(rawTable))[0]!.flag).toBe(expected as boolean)
  })

  test('a one-byte blob is unwrapped to its byte first', async () => {
    const { sqlite, db } = setup()
    sqlite.run('CREATE TABLE raw (id TEXT PRIMARY KEY, flag)')
    sqlite.run('INSERT INTO raw (id, flag) VALUES (?, ?)', ['a', new Uint8Array([1])])
    sqlite.run('INSERT INTO raw (id, flag) VALUES (?, ?)', ['b', new Uint8Array([0])])
    const rawTable = sqliteTable('raw', { id: uuid('id').primaryKey(), flag: sequelizeBool('flag') })
    expect((await db.select().from(rawTable).orderBy(rawTable.id)).map((r) => r.flag)).toEqual([true, false])
  })
})

test('parseSequelizeBool maps the strings and numbers Sequelize maps, and nothing else', () => {
  expect(['true', 'false', 1, 0, 'yes', 2, null, undefined, true].map(parseSequelizeBool)).toEqual([true, false, true, false, 'yes', 2, null, undefined, true])
})

describe('jsonText', () => {
  test('parses stored JSON text', async () => {
    const { sqlite, db } = setup()
    sqlite.run('INSERT INTO t (id, data) VALUES (?, ?)', ['a', '{"a":1}'])
    expect((await db.select().from(t))[0]!.data).toEqual({ a: 1 })
  })

  test('returns a bare number as is (NUMERIC affinity turns "123" into an integer)', async () => {
    const { sqlite, db } = setup()
    sqlite.run('INSERT INTO t (id, data) VALUES (?, ?)', ['a', '123'])
    expect(sqlite.query('SELECT typeof(data) AS ty FROM t').get()).toEqual({ ty: 'integer' })
    expect((await db.select().from(t))[0]!.data).toBe(123)
  })

  test('returns NULL as null', async () => {
    const { sqlite, db } = setup()
    sqlite.run('INSERT INTO t (id) VALUES (?)', ['a'])
    expect((await db.select().from(t))[0]!.data).toBeNull()
  })

  test('stringifies on write and round-trips objects, arrays, strings and numbers', async () => {
    const { sqlite, db } = setup()
    const values = [{ a: [1, 2], b: null }, [1, 'x'], 'text', 42]
    for (const [i, data] of values.entries()) await db.insert(t).values({ id: String(i), data })
    expect(sqlite.query<{ data: string }, []>("SELECT data FROM t WHERE id = '0'").get()!.data).toBe('{"a":[1,2],"b":null}')
    expect((await db.select().from(t).orderBy(t.id)).map((r) => r.data)).toEqual(values)
  })
})

describe('uuid', () => {
  test('is a plain text column', async () => {
    const { db } = setup()
    await db.insert(t).values({ id: '2931a0f4-0000-4000-8000-000000000001' })
    expect((await db.select().from(t))[0]!.id).toBe('2931a0f4-0000-4000-8000-000000000001')
  })
})
