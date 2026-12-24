import { describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { authors, books, feeds, libraryItems, series } from '../../src/db/schema'
import type { BookExpanded } from '../../src/services/library-items'
import { useTempDir } from '../auth/helpers'
import { recordingPorts, type PortCall, wrongRecipients } from '../helpers/recording-ports'
import { signedInApp } from './helpers'

useTempDir()

const emitted = (calls: PortCall[], event: string) => calls.filter((c) => c.method === 'emitter' && c.args[0] === event).map((c) => c.args[1])

describe('item deletion (legacy ApiRouter helpers)', () => {
  test("deleting the last book of a series emits series_removed and closes the series' feed", async () => {
    const { ports, calls } = recordingPorts()
    const { request, ids, deps } = await signedInApp(ports)
    const seriesA = (await deps.db.select().from(series).where(eq(series.name, 'Series A')))[0]!
    // A second feed, for Series A, copied from the fixture's item feed
    const cols = deps.sqlite
      .query<{ name: string }, []>('PRAGMA table_info(feeds)')
      .all()
      .map((c) => c.name)
    const values = cols.map((c) => ({ id: "'series-feed-id'", slug: "'series-feed'", entityType: "'series'", entityId: `'${seriesA.id}'` })[c] ?? c)
    deps.sqlite.run(`INSERT INTO feeds (${cols.join(', ')}) SELECT ${values.join(', ')} FROM feeds LIMIT 1`)

    expect((await request('root', `/items/${ids.book1}`, { method: 'DELETE' })).status).toBe(200)
    expect(emitted(calls, 'series_removed')).toEqual([{ id: seriesA.id, libraryId: seriesA.libraryId }])
    expect(await deps.db.select().from(series).where(eq(series.id, seriesA.id))).toEqual([])
    expect(await deps.db.select().from(feeds).where(eq(feeds.entityId, seriesA.id))).toEqual([])
    expect(await deps.db.select().from(feeds).where(eq(feeds.entityId, ids.book1))).toEqual([])
    expect(emitted(calls, 'item_removed')).toEqual([{ id: ids.book1, libraryId: seriesA.libraryId }])
    expect(wrongRecipients(calls)).toEqual([])
    // Author One has an image, so they stay
    expect(emitted(calls, 'author_removed')).toEqual([])
  })

  test("deleting an author's last book emits author_removed", async () => {
    const { ports, calls } = recordingPorts()
    const { request, ids, deps } = await signedInApp(ports)
    const authorTwo = (await deps.db.select().from(authors).where(eq(authors.name, 'Author Two')))[0]!
    expect((await request('root', `/items/${ids.solo}`, { method: 'DELETE' })).status).toBe(200)
    expect(emitted(calls, 'author_removed')).toEqual([{ id: authorTwo.id, libraryId: authorTwo.libraryId }])
    expect(wrongRecipients(calls)).toEqual([])
    expect(await deps.db.select().from(authors).where(eq(authors.id, authorTwo.id))).toEqual([])
  })

  // P2-R47: legacy can keep the author (un-awaited media destroy races the check); the port always removes it
  test("batch delete of an author's last book removes the author", async () => {
    const { ports, calls } = recordingPorts()
    const { request, ids, deps } = await signedInApp(ports)
    const authorThree = (await deps.db.select().from(authors).where(eq(authors.name, 'Author Three')))[0]!
    const res = await request('root', '/items/batch/delete', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ libraryItemIds: [ids.ebook] }) })
    expect(res.status).toBe(200)
    expect(emitted(calls, 'author_removed')).toEqual([{ id: authorThree.id, libraryId: authorThree.libraryId }])
    expect(await deps.db.select().from(authors).where(eq(authors.id, authorThree.id))).toEqual([])
  })

  test("the item's cached covers and metadata folder go, other cache files stay", async () => {
    const { request, ids, deps } = await signedInApp()
    const covers = deps.areas.items.cache.coverCachePath
    mkdirSync(covers, { recursive: true })
    for (const name of [`${ids.solo}_400.webp`, `${ids.solo}_800.jpeg`, `${ids.book1}_400.webp`]) writeFileSync(join(covers, name), 'x')
    const itemMetadata = join(deps.config.metadataPath, 'items', ids.solo)
    mkdirSync(itemMetadata, { recursive: true })
    writeFileSync(join(itemMetadata, 'metadata.json'), '{}')

    expect((await request('root', `/items/${ids.solo}`, { method: 'DELETE' })).status).toBe(200)
    expect([`${ids.solo}_400.webp`, `${ids.solo}_800.jpeg`, `${ids.book1}_400.webp`].map((name) => existsSync(join(covers, name)))).toEqual([false, false, true])
    expect(existsSync(itemMetadata)).toBe(false)
  })

  // Upstream #5311: legacy keeps the old duration.
  test('the duration of a book counts its enabled tracks only, after disabling a track and after deleting a file', async () => {
    const { ports, calls } = recordingPorts()
    const { request, ids, deps } = await signedInApp(ports)
    const book = async () => (await deps.libraryItems.getExpandedById(ids.book1))!.media as BookExpanded
    const [one, two] = (await book()).audioFiles!
    await deps.db.update(books).set({ audioFiles: [{ ...one!, duration: 10 }, { ...two!, duration: 4.5 }], duration: 14.5 }).where(eq(books.id, (await book()).id))
    const updated = () => (calls.findLast((c) => c.args[0] === 'item_updated')!.args[1] as { media: BookExpanded }).media.duration
    for (const [exclude, duration] of [[true, 10], [false, 14.5]] as const) {
      const body = JSON.stringify({ orderedFileData: [{ ino: one!.ino }, { ino: two!.ino, exclude }] })
      expect((await request('root', `/items/${ids.book1}/tracks`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body })).status).toBe(200)
      expect([updated(), (await book()).duration]).toEqual([duration, duration])
    }
    expect((await request('root', `/items/${ids.book1}/file/${one!.ino}`, { method: 'DELETE' })).status).toBe(200)
    expect((await book()).duration).toBe(4.5)
    expect(updated()).toBe(4.5)
    expect((await request('root', `/items/${ids.book1}/file/${two!.ino}`, { method: 'DELETE' })).status).toBe(200)
    expect((await book()).duration).toBe(0)
  })

  test('deleting the last media file of a book marks the item missing', async () => {
    const { ports, calls } = recordingPorts()
    const { request, ids, deps } = await signedInApp(ports)
    const item = (await deps.libraryItems.getExpandedById(ids.solo))!
    const audio = item.libraryFiles!.find((lf) => lf.metadata.filename === 'book.m4b')!
    expect((await request('root', `/items/${ids.solo}/file/${audio.ino}`, { method: 'DELETE' })).status).toBe(200)
    expect((await deps.db.select({ isMissing: libraryItems.isMissing }).from(libraryItems).where(eq(libraryItems.id, ids.solo)))[0]!.isMissing).toBe(true)
    expect(calls.find((c) => c.method === 'libraryItemEmitter' && c.args[0] === 'item_updated')!.args[1]).toMatchObject({ id: ids.solo, isMissing: true })
  })
})
