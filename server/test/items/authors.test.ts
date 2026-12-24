import { describe, expect, spyOn, test } from 'bun:test'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { and, eq } from 'drizzle-orm'
import { authors, bookAuthors, bookSeries, libraries, series, users } from '../../src/db/schema'
import { useTempDir } from '../auth/helpers'
import { recordingPorts, wrongRecipients } from '../helpers/recording-ports'
import { signedInApp } from './helpers'

useTempDir()

const json = (body: unknown) => ({ method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

async function fixture() {
  const { ports, calls } = recordingPorts()
  const app = await signedInApp(ports)
  const byName = async (name: string) => (await app.deps.db.select().from(authors).where(eq(authors.name, name)))[0]!
  const seriesA = (await app.deps.db.select().from(series).where(eq(series.name, 'Series A')))[0]!
  /** Replaces part of a fixture user's permissions (the auth middleware reads them on each request). */
  const setPermissions = async (username: string, perms: Record<string, unknown>) => {
    const row = (await app.deps.db.select().from(users).where(eq(users.username, username)))[0]!
    await app.deps.db
      .update(users)
      .set({ permissions: { ...row.permissions!, ...perms } })
      .where(eq(users.id, row.id))
  }
  return { ...app, calls, byName, seriesA, setPermissions }
}

describe('authors (legacy AuthorController)', () => {
  test('a rename onto another author merges: bookAuthors move, the old author goes, events in legacy order', async () => {
    const { request, deps, calls, byName, ids } = await fixture()
    const [two, three] = [await byName('Author Two'), await byName('Author Three')]

    const res = await request('admin', `/authors/${three.id}`, json({ name: 'Author Two', description: 'dropped by the merge' }))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body).toEqual({ author: expect.objectContaining({ id: two.id, name: 'Author Two', description: null }), merged: true })
    expect(Object.keys(body)).toEqual(['author', 'merged'])

    expect(await deps.db.select().from(authors).where(eq(authors.id, three.id))).toEqual([])
    const links = await deps.db.select().from(bookAuthors).where(eq(bookAuthors.authorId, two.id))
    const ebook = (await deps.libraryItems.getExpandedById(ids.ebook))!
    expect(links.map((l) => l.bookId).sort()).toEqual([ebook.media.id, (await deps.libraryItems.getExpandedById(ids.solo))!.media.id].sort())
    expect(await deps.db.select().from(bookAuthors).where(eq(bookAuthors.authorId, three.id))).toEqual([])

    // AuthorController.update: items_updated (with the new author on the book), then author_removed, then author_updated
    const events = calls.filter((c) => c.method === 'emitter' || c.method === 'libraryItemsEmitter').map((c) => c.args[0])
    expect(events).toEqual(['items_updated', 'author_removed', 'author_updated'])
    expect(wrongRecipients(calls)).toEqual([])
    const updatedItems = calls.find((c) => c.args[0] === 'items_updated')!.args[1] as Array<{ id: string; media: { authors: Array<{ id: string }> } }>
    expect(updatedItems.map((li) => [li.id, li.media.authors.map((a) => a.id)])).toEqual([[ids.ebook, [two.id]]])
    expect(calls.find((c) => c.args[0] === 'author_removed')!.args[1]).toMatchObject({ id: three.id, name: 'Author Three' })
    expect(calls.find((c) => c.args[0] === 'author_updated')!.args[1]).toMatchObject({ id: two.id, numBooks: 2 })
  })

  test('a plain rename writes metadata and emits items_updated then author_updated', async () => {
    const { request, calls, byName, ids } = await fixture()
    const two = await byName('Author Two')
    const res = await request('admin', `/authors/${two.id}`, json({ name: 'New Name' }))
    expect(await res.json()).toMatchObject({ author: { id: two.id, name: 'New Name' }, updated: true })
    const events = calls.filter((c) => c.method === 'emitter' || c.method === 'libraryItemsEmitter').map((c) => c.args[0])
    expect(events).toEqual(['items_updated', 'author_updated'])
    expect(wrongRecipients(calls)).toEqual([])
    expect((calls[0]!.args[1] as Array<{ id: string }>).map((li) => li.id)).toEqual([ids.solo])
    expect(calls[1]!.args[1]).toMatchObject({ name: 'New Name', numBooks: 1 })
  })

  test('an author or series in a library the user cannot access is 404, not 403', async () => {
    const { get, deps, byName, seriesA, setPermissions } = await fixture()
    const podcasts = (await deps.db.select().from(libraries).where(eq(libraries.name, 'Podcasts')))[0]!
    await setPermissions('user', { accessAllLibraries: false, librariesAccessible: [podcasts.id] })
    expect((await get('user', `/authors/${(await byName('Author One')).id}?include=items`)).status).toBe(404)
    expect((await get('user', `/series/${seriesA.id}`)).status).toBe(404)
  })

  test('uploadImage refuses a user with update but without upload (403), nothing written', async () => {
    const { request, byName, setPermissions, calls } = await fixture()
    await setPermissions('user', { update: true, upload: false })
    const one = await byName('Author One')
    const res = await request('user', `/authors/${one.id}/image`, { ...json({ url: 'http://127.0.0.1:1/a.jpg' }), method: 'POST' })
    expect(res.status).toBe(403)
    expect(calls).toEqual([])
  })

  test('an image file that cannot be unlinked answers the 500 page and keeps imagePath (legacy: the process exits)', async () => {
    const { request, deps, byName, calls } = await fixture()
    const two = await byName('Author Two')
    // A directory: `unlink` fails (EISDIR/EPERM) as it would on EACCES
    const dir = join(deps.config.metadataPath, 'authors', 'is-a-dir')
    mkdirSync(dir, { recursive: true })
    await deps.db.update(authors).set({ imagePath: dir }).where(eq(authors.id, two.id))

    const res = await request('root', `/authors/${two.id}/image`, { method: 'DELETE' })
    expect(res.status).toBe(500)
    expect(await res.text()).toContain('<pre>Internal Server Error</pre>')
    expect((await byName('Author Two')).imagePath).toBe(dir)
    expect(calls.filter((c) => c.args[0] === 'author_updated')).toEqual([])
  })

  test('include=items,series sorts each series naturally by sequence; ties keep item order; null sorts as "null"', async () => {
    const { get, deps, byName, seriesA, ids } = await fixture()
    const one = await byName('Author One')
    const bookId = async (id: string) => (await deps.libraryItems.getExpandedById(id))!.media.id
    const [book1, solo, ebook] = [await bookId(ids.book1), await bookId(ids.solo), await bookId(ids.ebook)]
    const now = new Date()
    const seriesB = crypto.randomUUID()
    await deps.db.insert(series).values({ id: seriesB, name: 'Series B', nameIgnorePrefix: 'Series B', libraryId: seriesA.libraryId, createdAt: now, updatedAt: now })
    for (const bookIdValue of [solo, ebook]) await deps.db.insert(bookAuthors).values({ id: crypto.randomUUID(), bookId: bookIdValue, authorId: one.id, createdAt: now })
    await deps.db.update(bookSeries).set({ sequence: '10' }).where(eq(bookSeries.bookId, book1))
    const link = (bookIdValue: string, seriesId: string, sequence: string | null) => deps.db.insert(bookSeries).values({ id: crypto.randomUUID(), bookId: bookIdValue, seriesId, sequence, createdAt: now })
    await link(solo, seriesA.id, '2')
    await link(ebook, seriesA.id, null)
    await link(solo, seriesB, '1')
    await link(ebook, seriesB, '1')

    const body = await (await get('root', `/authors/${one.id}?include=items,series`)).json()
    const itemOrder = body.libraryItems.map((li: { id: string }) => li.id)
    const bySeries = Object.fromEntries(body.series.map((s: { name: string; items: Array<{ id: string; media: { metadata: { series: { sequence: string | null } } } }> }) => [s.name, s.items.map((li) => [li.id, li.media.metadata.series.sequence])]))
    expect(bySeries['Series A']).toEqual([
      [ids.solo, '2'],
      [ids.book1, '10'],
      [ids.ebook, null]
    ])
    // Upstream #5008: a blank sequence in a legacy database is no sequence
    for (const blank of ['', ' ']) {
      await deps.db.update(bookSeries).set({ sequence: blank }).where(and(eq(bookSeries.bookId, ebook), eq(bookSeries.seriesId, seriesA.id)))
      const again = await (await get('root', `/authors/${one.id}?include=items,series`)).json()
      expect(again.series.find((s: { name: string }) => s.name === 'Series A').items.map((li: { id: string }) => li.id)).toEqual([ids.solo, ids.book1, ids.ebook])
    }
    // A tie keeps the order of the author's items
    expect(bySeries['Series B']).toEqual(itemOrder.filter((id: string) => id !== ids.book1).map((id: string) => [id, '1']))
  })

  test('an array or object include answers the 500 page (legacy: TypeError, the process exits)', async () => {
    const { get, byName, seriesA } = await fixture()
    const one = await byName('Author One')
    for (const path of [`/authors/${one.id}?include=items&include=series`, `/authors/${one.id}?include[a]=1`, `/series/${seriesA.id}?include=progress&include=rssfeed`]) {
      const res = await get('user', path)
      expect(res.status).toBe(500)
      expect(await res.text()).toContain('Internal Server Error')
    }
  })

  test('a new and a removed image and a removal tell only the users of the library', async () => {
    const { request, deps, byName, calls } = await fixture()
    const two = await byName('Author Two')
    const path = join(deps.config.metadataPath, 'authors', 'a.jpg')
    spyOn(deps.areas.items.authors, 'saveAuthorImage').mockResolvedValue({ path })
    expect((await request('root', `/authors/${two.id}/image`, { ...json({ url: 'https://covers.test/a.jpg' }), method: 'POST' })).status).toBe(200)
    expect((await request('root', `/authors/${two.id}/image`, { method: 'DELETE' })).status).toBe(200)
    expect((await request('root', `/authors/${two.id}`, { method: 'DELETE' })).status).toBe(200)
    expect(calls.filter((c) => c.method === 'emitter').map((c) => c.args[0])).toEqual(['author_updated', 'author_updated', 'author_removed'])
    expect(wrongRecipients(calls)).toEqual([])
  })
})

describe('series (legacy SeriesController)', () => {
  test("include=rssfeed carries the series' feed", async () => {
    const { get, deps, seriesA } = await fixture()
    const cols = deps.sqlite
      .query<{ name: string }, []>('PRAGMA table_info(feeds)')
      .all()
      .map((c) => c.name)
    const values = cols.map((c) => ({ id: "'series-feed-id'", slug: "'series-feed'", entityType: "'series'", entityId: `'${seriesA.id}'` })[c] ?? c)
    deps.sqlite.run(`INSERT INTO feeds (${cols.join(', ')}) SELECT ${values.join(', ')} FROM feeds LIMIT 1`)
    const body = await (await get('user', `/series/${seriesA.id}?include=rssfeed`)).json()
    expect(body.rssFeed).toMatchObject({ id: 'series-feed-id', entityType: 'series', entityId: seriesA.id })
  })

  test('renaming onto a name the library already has answers the 500 page and writes nothing (legacy: the process exits)', async () => {
    const { request, deps, seriesA, calls } = await fixture()
    const now = new Date()
    await deps.db.insert(series).values({ id: crypto.randomUUID(), name: 'Other', nameIgnorePrefix: 'Other', libraryId: seriesA.libraryId, createdAt: now, updatedAt: now })
    const res = await request('admin', `/series/${seriesA.id}`, json({ name: 'Other' }))
    expect(res.status).toBe(500)
    expect((await deps.db.select().from(series).where(eq(series.id, seriesA.id)))[0]).toEqual(seriesA)
    expect(calls).toEqual([])
  })

  test('a change emits series_updated with the new JSON; the same values write nothing', async () => {
    const { request, seriesA, calls } = await fixture()
    expect(await (await request('admin', `/series/${seriesA.id}`, json({ name: 'Series A' }))).json()).toMatchObject({ name: 'Series A', updatedAt: seriesA.updatedAt.valueOf() })
    expect(calls).toEqual([])
    const body = await (await request('admin', `/series/${seriesA.id}`, json({ description: 'D' }))).json()
    expect(calls.map((c) => [c.method, c.args[0], c.args[1]])).toEqual([['emitter', 'series_updated', body]])
    expect(wrongRecipients(calls)).toEqual([])
  })
})
