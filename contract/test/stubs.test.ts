import { afterAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { needsStub, startStubIfNeeded } from '../src/run'
import type { ContractCase } from '../src/types'
import { startStubServer } from '../stubs/index'

const root = mkdtempSync(path.join(tmpdir(), 'abs-stubs-test-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))
const stubDir = (files: Record<string, string>) => {
  const dir = mkdtempSync(path.join(root, 'd-'))
  for (const [name, src] of Object.entries(files)) writeFileSync(path.join(dir, name), src)
  return dir
}
const route = (key: string, text: string) => `export const routes = { '${key}': () => new Response('${text}') }`

describe('startStubServer', () => {
  test('serves every module\'s routes, auto-discovered; unknown paths and methods are 404', async () => {
    const dir = stubDir({ 'a.ts': route('GET /a/x', 'from a'), 'b.ts': route('GET /b/x', 'from b'), 'index.ts': `throw new Error('index.ts must not be loaded')` })
    const stub = await startStubServer(dir)
    try {
      expect(await (await fetch(`${stub.origin}/a/x`)).text()).toBe('from a')
      expect(await (await fetch(`${stub.origin}/b/x`)).text()).toBe('from b')
      expect((await fetch(`${stub.origin}/a/nope`)).status).toBe(404)
      expect((await fetch(`${stub.origin}/a/x`, { method: 'POST' })).status).toBe(404)
      expect(stub.origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
    } finally {
      await stub.stop()
    }
  })

  test('a key outside the module\'s /<area>/ prefix throws', async () => {
    await expect(startStubServer(stubDir({ 'a.ts': route('GET /a/x', '1'), 'b.ts': route('GET /a/x', '2') }))).rejects.toThrow('b.ts: key "GET /a/x" must start with /b/')
  })

  test('the same key twice (the method is case-insensitive) throws', async () => {
    const dir = stubDir({ 'a.ts': `export const routes = { 'GET /a/x': () => new Response('1'), 'get /a/x': () => new Response('2') }` })
    await expect(startStubServer(dir)).rejects.toThrow('a.ts: duplicate key "get /a/x"')
  })

  test('a key without a method is an error', async () => {
    await expect(startStubServer(stubDir({ 'a.ts': route('/a/x', '1') }))).rejects.toThrow('a.ts: key "/a/x" must look like "GET /a/path"')
  })
})

describe('needsStub (the stub starts only when a selected case uses {{stubOrigin}})', () => {
  const kase = (over: Partial<ContractCase> = {}): ContractCase => ({ name: 't', method: 'GET', path: '/x', as: 'root', ...over })

  test('false when no case mentions it', () => {
    expect(needsStub([kase(), kase({ body: { a: 1 }, headers: { 'x-a': 'b' } })])).toBe(false)
  })

  test.each([
    ['path', { path: '/x?u={{stubOrigin}}/feed' }],
    ['headers', { headers: { 'x-url': '{{stubOrigin}}/a' } }],
    ['body', { method: 'POST', body: { url: '{{stubOrigin}}/a' } }],
    ['setup', { setup: [{ method: 'PATCH', path: '/x', as: 'root', body: { url: '{{stubOrigin}}/a' } }] }]
  ] as const)('true when only the case %s uses it', (_where, over) => {
    expect(needsStub([kase(), kase(over as Partial<ContractCase>)])).toBe(true)
  })
})

describe('startStubIfNeeded', () => {
  const kase = (over: Partial<ContractCase> = {}): ContractCase => ({ name: 't', method: 'GET', path: '/x', as: 'root', ...over })
  const dir = () => stubDir({ 'a.ts': route('GET /a/x', 'ok') })

  test('starts the stub when one case uses {{stubOrigin}} only in its setup', async () => {
    const stub = await startStubIfNeeded([kase(), kase({ setup: [{ method: 'PATCH', path: '/x', as: 'root', body: { u: '{{stubOrigin}}/a/x' } }] })], dir())
    try {
      expect(stub).toBeDefined()
      expect(await (await fetch(`${stub!.origin}/a/x`)).text()).toBe('ok')
    } finally {
      await stub?.stop()
    }
  })

  test('does not start it for a set without the placeholder', async () => {
    expect(await startStubIfNeeded([kase(), kase({ mutates: true })], dir())).toBeUndefined()
  })
})
