import { Database } from 'bun:sqlite'
import { describe, expect, test } from 'bun:test'
import { dumpDb, lostOrChanged, OWN_WRITES } from '../src/rollback'

function dumpAfter(change: string) {
  const db = new Database(':memory:')
  db.run('CREATE TABLE t (id TEXT PRIMARY KEY, v TEXT)')
  db.run('CREATE TABLE n (v TEXT)') // no key: addressed by rowid
  db.run("INSERT INTO t VALUES ('a', '1'), ('b', NULL)")
  db.run("INSERT INTO n VALUES ('x')")
  if (change) db.run(change)
  try {
    return dumpDb(db)
  } finally {
    db.close()
  }
}

describe('lostOrChanged', () => {
  test.each([
    ['nothing', '', []],
    ['a new row', "INSERT INTO t VALUES ('c', '3')", []],
    ['a deleted row', "DELETE FROM t WHERE id = 'a'", [{ table: 't', key: 'a', before: { id: 'a', v: '1' } }]],
    ['a changed value', "UPDATE t SET v = '2' WHERE id = 'a'", [{ table: 't', key: 'a', column: 'v', before: '1', after: '2' }]],
    ['null to empty text', "UPDATE t SET v = '' WHERE id = 'b'", [{ table: 't', key: 'b', column: 'v', before: null, after: '' }]],
    ['a table without a key', 'DELETE FROM n', [{ table: 'n', key: '1', before: { v: 'x' } }]],
    ['a table that is gone', 'DROP TABLE n', [{ table: 'n', key: '1', before: { v: 'x' } }]]
  ] as const)('%s', (_name, change, expected) => {
    expect(lostOrChanged(dumpAfter(''), dumpAfter(change))).toEqual(expected as never)
  })
})

test('legacy may fill an empty OpenID button text, a custom one must stay', () => {
  const settings = (authOpenIDButtonText: string | null) => JSON.stringify({ version: '2.39.0', authOpenIDButtonText })
  const own = (before: string | null, after: string | null) => OWN_WRITES.some((o) => o.is({ table: 'settings', key: 'server-settings', column: 'value', before: settings(before), after: settings(after) }))
  expect(own(null, 'Login with OpenId')).toBe(true)
  expect(own('Our login', 'Login with OpenId')).toBe(false)
  expect(own(null, 'Other')).toBe(false)
})
