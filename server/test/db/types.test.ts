import { Database } from 'bun:sqlite'
import { describe, expect, test } from 'bun:test'
import { gt } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/bun-sqlite'
import { sqliteTable } from 'drizzle-orm/sqlite-core'
import { jsonText, sequelizeBool, sequelizeDate, uuid } from '../../src/db/types'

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

  test('null stays null', async () => {
    const { db } = setup()
    await db.insert(t).values({ id: 'a', flag: null })
    expect((await db.select().from(t))[0]!.flag).toBeNull()
  })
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
