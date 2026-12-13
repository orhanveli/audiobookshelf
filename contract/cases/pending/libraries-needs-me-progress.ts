// Stays pending until A3 (users) merges.
// PENDING: needs `PATCH /api/me/progress/...` (the me-writes area, not merged), and for continue-series `PATCH /api/items/:id/media` (A2). Move to contract/cases/ when it is.
// Shelves the fixture cannot reach without progress: continue-reading, read-again, podcast continue-listening. Unit tests pin
// them meanwhile (server/test/libraries/personalized.test.ts). Each case gets a fresh server pair through `setup`.
import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { ContractCase, ContractRequest } from '../../src/types'

const db = new Database(path.resolve(import.meta.dir, '../../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const id = (mediaType: string, where = '1 = 1') => db.query<{ id: string }, [string]>(`SELECT li.id FROM libraryItems li JOIN libraries l ON l.id = li.libraryId WHERE l.mediaType = ? AND ${where} LIMIT 1`).get(mediaType)!.id
const books = db.query<{ id: string }, []>("SELECT id FROM libraries WHERE mediaType = 'book'").get()!.id
const podcasts = db.query<{ id: string }, []>("SELECT id FROM libraries WHERE mediaType = 'podcast'").get()!.id
const ebook = id('book', "li.mediaId IN (SELECT id FROM books WHERE json_array_length(audioFiles) = 0)")
const podcast = id('podcast')
const episode = db.query<{ id: string }, []>('SELECT id FROM podcastEpisodes LIMIT 1').get()!.id
db.close()

const patch = (p: string, body: unknown): ContractRequest => ({ method: 'PATCH', path: `/api/me/progress/${p}`, as: 'user', body })
const shelves = (name: string, library: string, setup: ContractRequest[]): ContractCase => ({ name: `libraries: ${name}`, method: 'GET', path: `/api/libraries/${library}/personalized`, as: 'user', setup })

const d2 = new Database(path.resolve(import.meta.dir, '../../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const itemOf = (title: string) => d2.query<{ id: string }, [string]>('SELECT li.id FROM libraryItems li JOIN books b ON b.id = li.mediaId WHERE b.title = ?').get(title)!.id
const [soloId, book1Id] = [itemOf('Book Solo'), itemOf('Book 1')]
d2.close()
// Book 1 finished, Book Solo joins Series A at `sequence`; with `laterOnly` the library setting is on too.
const seriesSetup = (laterOnly: boolean, sequence = '9'): ContractRequest[] => [
  patch(book1Id, { isFinished: true, currentTime: 100, duration: 100 }),
  { method: 'PATCH', path: `/api/items/${soloId}/media`, as: 'admin', body: { metadata: { series: [{ name: 'Series A', sequence }] } } },
  ...(laterOnly ? [{ method: 'PATCH' as const, path: `/api/libraries/${books}`, as: 'admin' as const, body: { settings: { onlyShowLaterBooksInContinueSeries: true } } }] : [])
]

export const cases: ContractCase[] = [
  shelves('personalized continue-reading (ebook in progress)', books, [patch(ebook, { ebookProgress: 0.4, ebookLocation: 'epubcfi(/6/2)' })]),
  shelves('personalized read-again (ebook finished)', books, [patch(ebook, { ebookProgress: 1, isFinished: true })]),
  shelves('personalized podcast continue-listening', podcasts, [patch(`${podcast}/${episode}`, { currentTime: 30, duration: 100 })]),
  shelves('personalized podcast continue-listening hidden', podcasts, [patch(`${podcast}/${episode}`, { currentTime: 30, duration: 100, hideFromContinueListening: true })]),
  // Continue Series: needs a finished Book 1 (me-writes) and a second book in Series A (`PATCH /items/:id/media`, A2): the fixture has one book per series.
  shelves('personalized continue-series', books, seriesSetup(false)),
  shelves('personalized continue-series, only later books (nothing later: Book 1 is #1, Solo #0.5)', books, seriesSetup(true, '0.5')),
  shelves('personalized continue-series, only later books (a later one)', books, seriesSetup(true, '9'))
]
