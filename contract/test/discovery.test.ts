import { afterAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { cases, loadCases } from '../cases/index'

const dir = mkdtempSync(path.join(tmpdir(), 'abs-discovery-test-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))
const caseOf = (name: string) => `{ name: '${name}', method: 'GET', path: '/x', as: 'anon' }`

describe('loadCases', () => {
  test('loads cases/*.ts sorted by file name; index.ts and pending/ are skipped', async () => {
    mkdirSync(path.join(dir, 'pending'))
    writeFileSync(path.join(dir, 'b.ts'), `export const cases = [${caseOf('b1')}, ${caseOf('b2')}]`)
    writeFileSync(path.join(dir, 'a.ts'), `export const cases = [${caseOf('a1')}]`)
    writeFileSync(path.join(dir, 'index.ts'), `throw new Error('index.ts must not be loaded')`)
    writeFileSync(path.join(dir, 'pending', 'x.ts'), `throw new Error('pending must not be loaded')`)
    expect((await loadCases(dir)).map((c) => c.name)).toEqual(['a1', 'b1', 'b2'])
  })

  test('a case file without an exported `cases` array is an error naming the file', async () => {
    const bad = mkdtempSync(path.join(dir, 'bad-'))
    writeFileSync(path.join(bad, 'oops.ts'), `export const oopsCases = []`)
    await expect(loadCases(bad)).rejects.toThrow('oops.ts must export `cases`')
  })
})

describe('registered cases', () => {
  test('the real cases/ directory is discovered', () => {
    expect(cases.length).toBeGreaterThan(0)
    expect(new Set(cases.map((c) => c.name)).size).toBe(cases.length)
  })
})
