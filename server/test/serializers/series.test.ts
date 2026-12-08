import { beforeEach, describe, expect, test } from 'bun:test'
import { makeApp, useTempDir } from '../auth/helpers'
import { asJson, fixtureJson, withPrefixes } from '../helpers/fixture-items'
import { series } from '../../src/db/schema'
import { seriesToJSONMinimal, seriesToOldJSON } from '../../src/serializers/series'

useTempDir()
beforeEach(() => withPrefixes(['the', 'a']))

// Key lists copied from legacy models/Series.js. Legacy has no `toOldJSONExpanded` for Series (S5 brief names `seriesToOldJSONExpanded`; see the task report).
const SERIES_KEYS = ['id', 'name', 'nameIgnorePrefix', 'description', 'addedAt', 'updatedAt', 'libraryId']

describe('seriesToOldJSON (legacy Series.toOldJSON)', () => {
  test('key order and values equal legacy GET /api/series/:id', async () => {
    const { deps } = await makeApp()
    const rows = await deps.db.select().from(series)
    const legacy = fixtureJson<Array<{ id: string }>>('series.json')
    expect(rows.length).toBe(legacy.length)
    for (const row of rows) {
      const json = seriesToOldJSON(row)
      expect(Object.keys(json)).toEqual(SERIES_KEYS)
      expect(asJson(json)).toEqual(legacy.find((s) => s.id === row.id)!)
    }
  })

  test('nameIgnorePrefix moves the sorting prefix to the end', async () => {
    const { deps } = await makeApp()
    const row = (await deps.db.select().from(series))[0]!
    expect(seriesToOldJSON({ ...row, name: 'The Saga' }).nameIgnorePrefix).toBe('Saga, The')
    expect(seriesToOldJSON({ ...row, name: 'Saga' }).nameIgnorePrefix).toBe('Saga')
  })

  test('minimal (legacy Series.toJSONMinimal): id, name, sequence', async () => {
    const { deps } = await makeApp()
    const row = (await deps.db.select().from(series))[0]!
    expect(Object.keys(seriesToJSONMinimal(row, '2'))).toEqual(['id', 'name', 'sequence'])
    expect(seriesToJSONMinimal(row, '2')).toEqual({ id: row.id, name: row.name, sequence: '2' })
  })
})
