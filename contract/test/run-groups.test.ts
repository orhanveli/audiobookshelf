import { describe, expect, test } from 'bun:test'
import { parseShard, runGroups, selectShard } from '../src/run'
import type { ContractCase } from '../src/types'

const kase = (over: Partial<ContractCase> = {}): ContractCase => ({ name: 't', method: 'GET', path: '/x', as: 'root', ...over })
const names = (groups: { cases: { name: string }[] }[]) => groups.map((g) => g.cases.map((c) => c.name))

describe('pairGroup', () => {
  test('isolated cases with the same pairGroup share one group, in input order', () => {
    const groups = runGroups([
      kase({ name: 'a1', mutates: true, pairGroup: 'g' }),
      kase({ name: 'x', mutates: true }),
      kase({ name: 'a2', mutates: true, pairGroup: 'g' })
    ])
    expect(names(groups)).toEqual([['a1', 'a2'], ['x']])
    expect(groups[0]!.area).toBe('mut')
  })

  test('different or no pairGroup stays separate', () => {
    expect(names(runGroups([kase({ name: 'a', mutates: true, pairGroup: 'g1' }), kase({ name: 'b', mutates: true, pairGroup: 'g2' }), kase({ name: 'c', mutates: true }), kase({ name: 'd', mutates: true })]))).toEqual([['a'], ['b'], ['c'], ['d']])
  })

  test('a group carries the actors of every member and of their setup', () => {
    const [g] = runGroups([kase({ name: 'a', as: 'admin', mutates: true, pairGroup: 'g' }), kase({ name: 'b', as: 'tagged', setup: [{ method: 'PATCH', path: '/x', as: 'root' }], pairGroup: 'g' })])
    expect([...g!.actors].sort()).toEqual(['admin', 'root', 'tagged'])
  })

  test('members with a different env cannot share a pair', () => {
    expect(() => runGroups([kase({ name: 'a', env: { ALLOW_CORS: '1' }, pairGroup: 'g' }), kase({ name: 'b', mutates: true, pairGroup: 'g' })])).toThrow('pairGroup "g"')
  })

  test('a read-only case keeps sharing the read-only pair even with a pairGroup', () => {
    expect(names(runGroups([kase({ name: 'a', pairGroup: 'g' }), kase({ name: 'b' })]))).toEqual([['a', 'b']])
  })
})

describe('files', () => {
  test('files without mutates is an error, not a vacuous pass', () => {
    expect(() => runGroups([kase({ name: 'f', env: { ALLOW_CORS: '1' }, files: ['<MEDIA>/a'] })])).toThrow('`files` is compared only after a mutating case')
    expect(runGroups([kase({ name: 'f', mutates: true, files: ['<MEDIA>/a'] })])).toHaveLength(1)
  })
})

describe('--shard', () => {
  const many = Array.from({ length: 40 }, (_, i) => kase({ name: `case ${i}`, mutates: true }))
  const groups = runGroups(many)

  test('parseShard accepts i/n and rejects the rest', () => {
    expect(parseShard('2/4')).toEqual({ index: 2, total: 4 })
    for (const bad of ['0/4', '5/4', '1/0', 'a/b', '1', '1/2/3', '1.5/2', '']) expect(parseShard(bad)).toBeUndefined()
  })

  test('shards are disjoint and together cover every group', () => {
    const parts = [1, 2, 3].map((i) => selectShard(groups, { index: i, total: 3 }))
    const all = parts.flatMap((p) => names(p).map((n) => n[0]))
    expect(all.sort()).toEqual(many.map((c) => c.name).sort())
    expect(new Set(all).size).toBe(all.length)
    for (const p of parts) expect(p.length).toBeGreaterThan(0)
  })

  test('the split depends only on the first case name: stable across runs and when other groups change', () => {
    const a = names(selectShard(groups, { index: 1, total: 2 }))
    expect(names(selectShard(runGroups(many), { index: 1, total: 2 }))).toEqual(a)
    const fewer = runGroups(many.slice(0, 20))
    const inA = new Set(a.map((n) => n[0]))
    for (const g of names(selectShard(fewer, { index: 1, total: 2 }))) expect(inA.has(g[0]!)).toBe(true)
  })

  test('a pairGroup stays whole, placed by its first case', () => {
    const gs = runGroups([kase({ name: 'p1', mutates: true, pairGroup: 'g' }), kase({ name: 'p2', mutates: true, pairGroup: 'g' }), ...many])
    const hit = [1, 2].map((i) => names(selectShard(gs, { index: i, total: 2 })).find((n) => n[0] === 'p1'))
    expect(hit.filter(Boolean)).toEqual([['p1', 'p2']])
  })
})
