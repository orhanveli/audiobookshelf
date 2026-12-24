import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { asc, eq } from 'drizzle-orm'
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig } from '../../src/config'
import { createDb, schema, type Db } from '../../src/db'
import { openSqlite } from '../../src/db/sqlite'

let dir: string
let sqlite: ReturnType<typeof openSqlite>
let db: Db
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'abs-createdb-'))
  copyFileSync(join(import.meta.dir, '../fixtures/db-2.38.sqlite'), join(dir, 'absdatabase.sqlite'))
  sqlite = openSqlite(loadConfig({ CONFIG_PATH: dir, SQLITE_CUSTOM_LIB_PATH: process.env.SQLITE_CUSTOM_LIB_PATH }))
  db = createDb(sqlite)
})
afterEach(() => {
  sqlite.close()
  rmSync(dir, { recursive: true, force: true })
})

describe('createDb', () => {
  test('runs a typed query against a copy of the 2.38 fixture', async () => {
    const rows = await db.select().from(schema.migrationsMeta).orderBy(asc(schema.migrationsMeta.key))
    expect(rows).toEqual([
      { key: 'maxVersion', value: '2.38.0' },
      { key: 'version', value: '2.38.0' }
    ])
  })

  test('has the schema attached, so the relational query API works', async () => {
    const row = await db.query.migrationsMeta.findFirst({ where: (m, { eq }) => eq(m.key, 'version') })
    expect(row?.value).toBe('2.38.0')
  })

  test('writes and reads back through the Sequelize column types', async () => {
    const now = new Date('2026-12-07T10:11:53.046Z')
    await db.insert(schema.settings).values({ key: 'probe', value: { a: [1, 2] }, createdAt: now, updatedAt: now })
    const [row] = await db.select().from(schema.settings).where(eq(schema.settings.key, 'probe'))
    expect(row).toEqual({ key: 'probe', value: { a: [1, 2] }, createdAt: now, updatedAt: now })
    expect(sqlite.query("SELECT createdAt FROM settings WHERE key = 'probe'").get()).toEqual({ createdAt: '2026-12-07 10:11:53.046 +00:00' })
  })
})
