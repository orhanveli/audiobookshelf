import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SQLiteSyncDialect } from 'drizzle-orm/sqlite-core'
import { sql } from 'drizzle-orm'
import { loadConfig } from '../../src/config'
import { createDb } from '../../src/db'
import { books } from '../../src/db/schema'
import { openSqlite } from '../../src/db/sqlite'
import { TextSearch } from '../../src/services/queries/library-item-filters'

const render = (text: TextSearch) => new SQLiteSyncDialect().sqlToQuery(text.match(books.title))
// A stand-in db whose `unaccent` answers `normalized` (what the extension would return for the query).
const stub = (normalized: string) => ({ all: async () => [{ normalized_query: normalized }] }) as never

describe('TextSearch.match SQL (legacy Database.TextSearchQuery, DB.js:978-1000)', () => {
  test('extension on, query without accents: the column is folded too', async () => {
    const q = render(await TextSearch.create(stub('Book'), true, 'Book'))
    expect(q.sql).toBe('unaccent("books"."title") LIKE ?')
    expect(q.params).toEqual(['%Book%'])
  })

  test('extension on, query with an accent: the column is compared as it is', async () => {
    const q = render(await TextSearch.create(stub('Book'), true, 'Böok'))
    expect(q.sql).toBe('"books"."title" LIKE ?')
    expect(q.params).toEqual(['%Böok%'])
  })

  test('extension off: plain LIKE, the db is not asked to fold', async () => {
    const text = await TextSearch.create({ all: async () => { throw new Error('unaccent called') } } as never, false, 'Böok')
    expect(render(text).sql).toBe('"books"."title" LIKE ?')
  })

  test('the pattern is a bound parameter, never spliced', async () => {
    const q = render(await TextSearch.create(stub("x'; DROP TABLE books; --"), true, "x'; DROP TABLE books; --"))
    expect(q.sql).not.toContain('DROP')
    expect(q.params).toEqual(["%x'; DROP TABLE books; --%"])
  })
})

describe('TextSearch with the nunicode extension', () => {
  const dir = mkdtempSync(join(tmpdir(), 'abs-textsearch-'))
  let sqlite: ReturnType<typeof openSqlite>
  beforeAll(() => {
    if (process.env.NUSQLITE3_PATH) sqlite = openSqlite(loadConfig({ CONFIG_PATH: dir, SQLITE_CUSTOM_LIB_PATH: process.env.SQLITE_CUSTOM_LIB_PATH, NUSQLITE3_PATH: process.env.NUSQLITE3_PATH }))
  })
  afterAll(() => sqlite?.close())

  // Titles: precomposed ö, decomposed o + U+0308, plain.
  const titles = ['Böök', 'Böök', 'Book']
  const search = async (query: string) => {
    const db = createDb(sqlite)
    const text = await TextSearch.create(db, true, query)
    const rows = await db.all<{ t: string }>(sql`SELECT t FROM (SELECT ${titles[0]} AS t UNION ALL SELECT ${titles[1]} UNION ALL SELECT ${titles[2]}) WHERE ${text.match(sql`t`)}`)
    return rows.map((r) => r.t)
  }

  test.skipIf(!process.env.NUSQLITE3_PATH)('an unaccented query folds the column: it finds every spelling', async () => {
    expect(await search('book')).toEqual(titles)
  })

  test.skipIf(!process.env.NUSQLITE3_PATH)('an accented query compares the column as it is: only the same spelling (and LIKE is ASCII case-insensitive)', async () => {
    expect(await search('Böök')).toEqual([titles[0]!])
    expect(await search('Böök')).toEqual([titles[1]!])
  })
})
