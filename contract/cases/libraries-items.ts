import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { Actor, ContractCase } from '../src/types'

// Ids and filter values come from the committed fixture so a rebuilt fixture keeps the cases valid.
const db = new Database(path.resolve(import.meta.dir, '../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const idOf = (mediaType: string) => db.query<{ id: string }, [string]>('SELECT id FROM libraries WHERE mediaType = ?').get(mediaType)!.id
const books = idOf('book')
const podcasts = idOf('podcast')
const seriesId = db.query<{ id: string }, []>('SELECT id FROM series LIMIT 1').get()!.id
const authorId = db.query<{ id: string }, []>("SELECT id FROM authors WHERE name = 'Author One'").get()!.id
db.close()

const unknown = '00000000-0000-4000-8000-000000000000'
const actors: Actor[] = ['root', 'user', 'restricted', 'guest', 'tagged', 'apikey', 'anon']
// Legacy's client sends filter values as encodeURIComponent(base64(value)).
const enc = (value: string) => encodeURIComponent(Buffer.from(value).toString('base64'))

const bookSorts = ['media.metadata.title', 'media.metadata.authorName', 'media.metadata.authorNameLF', 'media.metadata.publishedYear', 'addedAt', 'size', 'birthtimeMs', 'mtimeMs', 'media.duration', 'progress']
// `random` is excluded: nondeterministic.
const podcastSorts = ['media.metadata.title', 'media.metadata.author', 'addedAt', 'size', 'birthtimeMs', 'mtimeMs', 'media.numTracks']

const bookFilters = [
  `genres.${enc('Fiction')}`,
  `genres.${enc('Mystery')}`,
  `genres.${enc('Nope')}`,
  `tags.${enc('adult')}`,
  `series.${enc(seriesId)}`,
  `series.${enc('no-series')}`,
  `authors.${enc(authorId)}`,
  `narrators.${enc('Narrator One')}`,
  `progress.${enc('finished')}`,
  `progress.${enc('in-progress')}`,
  `progress.${enc('not-started')}`,
  `progress.${enc('not-finished')}`,
  `progress.${enc('audio-in-progress')}`,
  `progress.${enc('ebook-in-progress')}`,
  `progress.${enc('ebook-finished')}`,
  `languages.${enc('English')}`,
  `languages.${enc('en')}`,
  `publishers.${enc('Fixture Press')}`,
  `publishedDecades.${enc('2020')}`,
  ...['asin', 'isbn', 'subtitle', 'publishedYear', 'description', 'publisher', 'language', 'cover', 'genres', 'tags', 'narrators', 'chapters', 'authors', 'series'].map((v) => `missing.${enc(v)}`),
  `tracks.${enc('none')}`,
  `tracks.${enc('multi')}`,
  `tracks.${enc('single')}`,
  `ebooks.${enc('ebook')}`,
  `ebooks.${enc('no-ebook')}`,
  `ebooks.${enc('supplementary')}`,
  `ebooks.${enc('no-supplementary')}`,
  'issues',
  'explicit',
  'abridged',
  'recent',
  'feed-open',
  'share-open'
]
const podcastFilters = [`genres.${enc('Fiction')}`, `tags.${enc('adult')}`, `languages.${enc('en')}`, 'explicit', 'issues', 'recent', 'feed-open', 'abridged']

const items = (library: string, query = '') => `/api/libraries/${library}/items${query ? `?${query}` : ''}`

export const cases: ContractCase[] = [
  ...actors.flatMap((as): ContractCase[] => [
    { name: `libraries: items book, no params as ${as}`, method: 'GET', path: items(books), as },
    { name: `libraries: items podcast, no params as ${as}`, method: 'GET', path: items(podcasts), as },
    { name: `libraries: items book, limit=2&page=1 as ${as}`, method: 'GET', path: items(books, 'limit=2&page=1'), as },
    { name: `libraries: items book, minified=1 as ${as}`, method: 'GET', path: items(books, 'minified=1'), as },
    { name: `libraries: items book, include=rssfeed,progress as ${as}`, method: 'GET', path: items(books, 'include=rssfeed,progress'), as },
    { name: `libraries: items book, collapseseries=1 as ${as}`, method: 'GET', path: items(books, 'collapseseries=1'), as },
    { name: `libraries: items podcast, include=rssfeed,numepisodesincomplete as ${as}`, method: 'GET', path: items(podcasts, 'include=rssfeed,numepisodesincomplete'), as }
  ]),
  { name: 'libraries: items book, include=share as admin', method: 'GET', path: items(books, 'include=share'), as: 'admin' },
  { name: 'libraries: items book, include=share as user', method: 'GET', path: items(books, 'include=share'), as: 'user' },
  { name: 'libraries: items book, limit=1&page=2 as root', method: 'GET', path: items(books, 'limit=1&page=2'), as: 'root' },
  { name: 'libraries: items book, limit=abc as root', method: 'GET', path: items(books, 'limit=abc'), as: 'root' },
  { name: 'libraries: items book, page without limit as root', method: 'GET', path: items(books, 'page=1'), as: 'root' },
  { name: 'libraries: items book, desc=1 without sort as root', method: 'GET', path: items(books, 'desc=1'), as: 'root' },
  { name: 'libraries: items book, unknown sort as root', method: 'GET', path: items(books, 'sort=nope'), as: 'root' },
  { name: 'libraries: items book, sequence sort without series filter as root', method: 'GET', path: items(books, 'sort=sequence'), as: 'root' },
  { name: 'libraries: items book, collapseseries=1 with title sort as root', method: 'GET', path: items(books, 'collapseseries=1&sort=media.metadata.title'), as: 'root' },
  { name: 'libraries: items book, series filter with collapseseries=1 as root', method: 'GET', path: items(books, `filter=series.${enc(seriesId)}&collapseseries=1`), as: 'root' },
  { name: 'libraries: items book, series filter with collapseseries=1 and sort as root', method: 'GET', path: items(books, `filter=series.${enc(seriesId)}&collapseseries=1&sort=media.metadata.title&desc=1`), as: 'root' },
  { name: 'libraries: items book, series filter with collapseseries=1 and bad sort as root', method: 'GET', path: items(books, `filter=series.${enc(seriesId)}&collapseseries=1&sort=nope`), as: 'root' },
  { name: 'libraries: items book, unknown series filter with collapseseries=1 as root', method: 'GET', path: items(books, `filter=series.${enc(unknown)}&collapseseries=1`), as: 'root' },
  { name: 'libraries: items book, series filter with collapseseries=1 as tagged', method: 'GET', path: items(books, `filter=series.${enc(seriesId)}&collapseseries=1`), as: 'tagged' },
  { name: 'libraries: items book, no-series filter with collapseseries=1 as root', method: 'GET', path: items(books, `filter=series.${enc('no-series')}&collapseseries=1`), as: 'root' },
  { name: 'libraries: items book, progress filter with collapseseries=1 as user', method: 'GET', path: items(books, `filter=progress.${enc('finished')}&collapseseries=1`), as: 'user' },
  { name: 'libraries: items book, missing authors filter with collapseseries=1 as root', method: 'GET', path: items(books, `filter=missing.${enc('authors')}&collapseseries=1`), as: 'root' },
  { name: 'libraries: items book, unknown filter group as root', method: 'GET', path: items(books, 'filter=nope'), as: 'root' },
  { name: 'libraries: items book, malformed base64 filter as root', method: 'GET', path: items(books, 'filter=genres.%E0%A4%A'), as: 'root' },
  { name: 'libraries: items book, invalid base64 characters filter as root', method: 'GET', path: items(books, 'filter=genres.!!!!'), as: 'root' },
  { name: 'libraries: items book, filter without encoding as root', method: 'GET', path: items(books, 'filter=genres.Fiction'), as: 'root' },
  { name: 'libraries: items book, empty filter value as root', method: 'GET', path: items(books, 'filter=genres.'), as: 'root' },
  { name: 'libraries: items book, limit=-1 (400)', method: 'GET', path: items(books, 'limit=-1'), as: 'user' },
  { name: 'libraries: items book, page=1.5 (400)', method: 'GET', path: items(books, 'page=1.5'), as: 'user' },
  { name: 'libraries: items inaccessible library as restricted (403)', method: 'GET', path: items(podcasts), as: 'restricted' },
  { name: 'libraries: items unknown library as user (404)', method: 'GET', path: items(unknown), as: 'user' },
  { name: 'libraries: items unknown library as restricted (403)', method: 'GET', path: items(unknown), as: 'restricted' },

  ...(['root', 'user'] as Actor[]).flatMap((as) =>
    bookSorts.flatMap((sort) => [0, 1].map((desc): ContractCase => ({ name: `libraries: items book, sort=${sort}&desc=${desc} as ${as}`, method: 'GET', path: items(books, `sort=${sort}&desc=${desc}`), as })))
  ),
  ...bookSorts.map((sort): ContractCase => ({ name: `libraries: items book, sort=${sort}&desc=1 as tagged`, method: 'GET', path: items(books, `sort=${sort}&desc=1`), as: 'tagged' })),
  ...podcastSorts.flatMap((sort) => [0, 1].map((desc): ContractCase => ({ name: `libraries: items podcast, sort=${sort}&desc=${desc} as root`, method: 'GET', path: items(podcasts, `sort=${sort}&desc=${desc}`), as: 'root' }))),
  { name: 'libraries: items podcast, sort=progress as root', method: 'GET', path: items(podcasts, 'sort=progress'), as: 'root' },
  { name: 'libraries: items podcast, sort=media.metadata.authorName as root', method: 'GET', path: items(podcasts, 'sort=media.metadata.authorName'), as: 'root' },

  ...bookFilters.flatMap((filter): ContractCase[] => [
    { name: `libraries: items book, filter=${filter} as user`, method: 'GET', path: items(books, `filter=${filter}`), as: 'user' },
    { name: `libraries: items book, filter=${filter} as tagged`, method: 'GET', path: items(books, `filter=${filter}`), as: 'tagged' },
    { name: `libraries: items book, filter=${filter} as root`, method: 'GET', path: items(books, `filter=${filter}`), as: 'root' }
  ]),
  ...podcastFilters.flatMap((filter): ContractCase[] => [
    { name: `libraries: items podcast, filter=${filter} as root`, method: 'GET', path: items(podcasts, `filter=${filter}`), as: 'root' },
    { name: `libraries: items podcast, filter=${filter} as user`, method: 'GET', path: items(podcasts, `filter=${filter}`), as: 'user' }
  ]),
  { name: 'libraries: items book, filter and sort and limit as user', method: 'GET', path: items(books, `filter=genres.${enc('Fiction')}&sort=addedAt&desc=1&limit=1&page=1&minified=1`), as: 'user' },
  { name: 'libraries: items book, progress sort with progress filter as user', method: 'GET', path: items(books, `filter=progress.${enc('finished')}&sort=progress&desc=1`), as: 'user' },
  { name: 'libraries: items book, authors filter with addedAt sort as user', method: 'GET', path: items(books, `filter=authors.${enc(authorId)}&sort=addedAt`), as: 'user' },
  { name: 'libraries: items book, series filter with sequence sort as root', method: 'GET', path: items(books, `filter=series.${enc(seriesId)}&sort=sequence&desc=1`), as: 'root' },
  { name: 'libraries: items book, series filter as restricted', method: 'GET', path: items(books, `filter=series.${enc(seriesId)}`), as: 'restricted' },
  { name: 'libraries: items book, explicit filter as guest', method: 'GET', path: items(books, 'filter=explicit'), as: 'guest' }
]
