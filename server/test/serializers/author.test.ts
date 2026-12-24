import { describe, expect, test } from 'bun:test'
import { useTempDir } from '../auth/helpers'
import { asJson, fixtureJson } from '../helpers/fixture-items'
import { authors } from '../../src/db/schema'
import { makeApp } from '../auth/helpers'
import { authorToOldJSON, authorToOldJSONExpanded } from '../../src/serializers/author'

useTempDir()

// Key lists copied from legacy models/Author.js.
const AUTHOR_KEYS = ['id', 'asin', 'name', 'description', 'imagePath', 'libraryId', 'addedAt', 'updatedAt']

describe('authorToOldJSON (legacy Author.toOldJSON)', () => {
  test('key order and values equal legacy GET /api/authors/:id for every fixture author', async () => {
    const { deps } = await makeApp()
    const rows = await deps.db.select().from(authors)
    const legacy = fixtureJson<Array<{ id: string }>>('authors.json')
    expect(rows.length).toBe(legacy.length)
    for (const row of rows) {
      const json = authorToOldJSON(row)
      expect(Object.keys(json)).toEqual(AUTHOR_KEYS)
      expect(asJson(json)).toEqual(legacy.find((a) => a.id === row.id)!)
    }
  })

  test('description is sanitised like legacy (allow-list) and becomes null when nothing is left', async () => {
    const { deps } = await makeApp()
    const row = (await deps.db.select().from(authors))[0]!
    expect(authorToOldJSON({ ...row, description: '<p>Hi<script>x()</script></p>' }).description).toBe('<p>Hi</p>')
    expect(authorToOldJSON({ ...row, description: '<script>x()</script>' }).description).toBeNull()
    expect(authorToOldJSON({ ...row, description: null }).description).toBeNull()
  })

  test('expanded appends numBooks (default 0)', async () => {
    const { deps } = await makeApp()
    const row = (await deps.db.select().from(authors))[0]!
    expect(Object.keys(authorToOldJSONExpanded(row, 3))).toEqual([...AUTHOR_KEYS, 'numBooks'])
    expect(authorToOldJSONExpanded(row, 3).numBooks).toBe(3)
    expect(authorToOldJSONExpanded(row).numBooks).toBe(0)
  })
})
