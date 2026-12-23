import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import Watcher, { type WatcherOptions } from '../../src/lib/watcher'
import { watcherDelivers } from '../helpers/watcher-delivers'

// Legacy `Watcher.js:64-71`.
const OPTIONS: WatcherOptions = {
  ignored: /(^|[\/\\])\../,
  renameDetection: true,
  renameTimeout: 2000,
  recursive: true,
  ignoreInitial: true,
  persistent: true
}

let root: string
let sub: string
let watcher: Watcher
let events: string[][]

async function until(cond: () => boolean, ms = 4000): Promise<void> {
  const end = Date.now() + ms
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out; events: ${JSON.stringify(events)}`)
    await Bun.sleep(20)
  }
}

const seen = (...event: string[]) => events.some((e) => e.join('|') === event.join('|'))

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'watcher-'))
  sub = join(root, 'sub')
  mkdirSync(sub)
  writeFileSync(join(sub, 'existing.mp3'), 'existing')
  writeFileSync(join(root, 'existing.txt'), 'existing')
  events = []
  watcher = new Watcher([root], OPTIONS)
  watcher
    .on('add', (path) => events.push(['add', path]))
    .on('unlink', (path) => events.push(['unlink', path]))
    .on('rename', (path, pathNext) => events.push(['rename', path, pathNext]))
  await new Promise<void>((ready) => watcher.on('ready', ready))
  await watcherDelivers(watcher, [join(root, 'existing.txt'), join(sub, 'existing.mp3')])
})

afterEach(() => {
  watcher.close()
  rmSync(root, { recursive: true, force: true })
})

// The watcher takes a rejected stat for a missing path, so a slow or wrong rejection here is silent.
test('stat of a missing path rejects at once with ENOENT', async () => {
  const ripstat = require('../../src/lib/watcher/ripstat').default
  const start = Date.now()
  await expect(ripstat(join(root, 'missing'))).rejects.toMatchObject({ code: 'ENOENT' })
  expect(Date.now() - start).toBeLessThan(1000)
})

describe('vendored watcher', () => {
  test('add fires for a new file in a subfolder', async () => {
    const file = join(sub, 'new.mp3')
    writeFileSync(file, 'new')
    await until(() => seen('add', file))
  })

  test('unlink fires for a removed file', async () => {
    const file = join(sub, 'existing.mp3')
    unlinkSync(file)
    await until(() => seen('unlink', file))
  })

  test('rename fires (from, to) for a renamed file, not unlink and add', async () => {
    const from = join(sub, 'existing.mp3')
    const to = join(sub, 'renamed.mp3')
    renameSync(from, to)
    await until(() => seen('rename', from, to))
    expect(events).toEqual([['rename', from, to]])
  })

  // Legacy passes `ignored`, which the library never reads (`porting/watcher-cron.md`).
  test('a dotfile is reported, although `ignored` matches it', async () => {
    const file = join(sub, '.hidden')
    writeFileSync(file, 'x')
    await until(() => seen('add', file))
  })

  test('ignoreInitial: an existing file fires nothing', async () => {
    await Bun.sleep(1000)
    expect(events).toEqual([])
  })

  test('a folder created after start is watched', async () => {
    const dir = join(root, 'later')
    mkdirSync(dir)
    const marker = join(dir, 'marker.txt')
    writeFileSync(marker, 'marker')
    await watcherDelivers(watcher, [marker])
    const file = join(dir, 'new.mp3')
    writeFileSync(file, 'new')
    await until(() => seen('add', file))
  }, 15_000)

  test('a renamed folder is still watched', async () => {
    const dir = join(root, 'renamed')
    renameSync(sub, dir)
    await watcherDelivers(watcher, [join(dir, 'existing.mp3')]) // the folder is watched again under its new name
    const file = join(dir, 'new.mp3')
    writeFileSync(file, 'new')
    await until(() => seen('add', file))
  }, 15_000)

  test('close stops events and leaves no handle', async () => {
    const script = `
      import { writeFileSync } from 'node:fs'
      import Watcher from ${JSON.stringify(resolve(import.meta.dir, '../../src/lib/watcher'))}
      const watcher = new Watcher([${JSON.stringify(root)}], { recursive: true, ignoreInitial: true, persistent: true, renameDetection: true })
      watcher.on('add', () => console.log('add'))
      watcher.on('ready', () => {
        watcher.close()
        writeFileSync(${JSON.stringify(join(root, 'after-close.mp3'))}, 'x')
      })
    `
    const child = Bun.spawn([process.execPath, '-e', script], { stdout: 'pipe', stderr: 'inherit' })
    const timer = setTimeout(() => child.kill(), 3000)
    const code = await child.exited
    clearTimeout(timer)
    expect(code).toBe(0)
    expect(await new Response(child.stdout).text()).toBe('')
  })
})
