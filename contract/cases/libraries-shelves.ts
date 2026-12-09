import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { Actor, ContractCase } from '../src/types'

const db = new Database(path.resolve(import.meta.dir, '../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const idOf = (mediaType: string) => db.query<{ id: string }, [string]>('SELECT id FROM libraries WHERE mediaType = ?').get(mediaType)!.id
const books = idOf('book')
const podcasts = idOf('podcast')
const seriesId = db.query<{ id: string }, []>('SELECT id FROM series LIMIT 1').get()!.id
const authorId = db.query<{ id: string }, []>("SELECT id FROM authors WHERE name = 'Author One'").get()!.id
db.close()

const unknown = '00000000-0000-4000-8000-000000000000'
const actors: Actor[] = ['root', 'admin', 'user', 'restricted', 'guest', 'tagged', 'apikey', 'anon']
const b64 = (v: string) => encodeURIComponent(Buffer.from(v).toString('base64'))
const get = (name: string, p: string, as: Actor, allow?: string[]): ContractCase => ({ name: `libraries: ${name} as ${as}`, method: 'GET', path: p, as, ...(allow && { allow }) })

// No `publishers` / `languages` series filter here: no Series A book carries either, so both would only show the empty path (unit-tested in personalized.test.ts).
// `discover` is ORDER BY RANDOM() in legacy: the order of its entities differs per run (membership and size are pinned in
// test/libraries/personalized.test.ts), so only its `/N/entities` is masked, and only for actors with more than one candidate
// (`user` and `tagged` have one: "Ebook Only", so their discover is compared whole). N is the shelf's position: recently-added and
// recent-series come first when they exist, and both are 60-day windows on `createdAt` (items, series), so it depends on the
// fixture's age. `tagged` sees no series, so never has recent-series.
const DAY_MS = 24 * 60 * 60 * 1000
const recent = (table: string) => {
  const d = new Database(path.resolve(import.meta.dir, '../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
  const newest = d.query<{ t: string | null }, []>(`SELECT max(createdAt) AS t FROM ${table}`).get()!.t
  d.close()
  // Sequelize stores "YYYY-MM-DD HH:MM:SS.mmm +00:00"; the ISO form below parses everywhere.
  return !!newest && Date.now() - Date.parse(newest.replace(' +00:00', 'Z').replace(' ', 'T')) < 60 * DAY_MS
}
const discoverIndex = (as: Actor) => (recent('libraryItems') ? 1 : 0) + (recent('series') && as !== 'tagged' ? 1 : 0)
const MASKED_DISCOVER: Actor[] = ['root', 'admin', 'restricted', 'guest', 'apikey']
const discover = (as: Actor) => (MASKED_DISCOVER.includes(as) ? [`/${discoverIndex(as)}/entities`] : undefined)

export const cases: ContractCase[] = [
  ...actors.flatMap((as): ContractCase[] => [
    get('personalized book', `/api/libraries/${books}/personalized`, as, discover(as)),
    get('personalized podcast', `/api/libraries/${podcasts}/personalized`, as),
    get('series book', `/api/libraries/${books}/series?limit=10`, as),
    get('series podcast', `/api/libraries/${podcasts}/series?limit=10`, as),
    get('authors book', `/api/libraries/${books}/authors`, as),
    get('narrators podcast', `/api/libraries/${podcasts}/narrators`, as),
    get('recent-episodes podcast', `/api/libraries/${podcasts}/recent-episodes?limit=10`, as),
    get('recent-episodes book (404)', `/api/libraries/${books}/recent-episodes`, as)
  ]),
  ...(['root', 'admin', 'user', 'apikey', 'anon'] as Actor[]).map((as) => get('narrators book', `/api/libraries/${books}/narrators`, as)),
  ...['limit=1', 'limit=10&include=rssfeed', 'limit=2&page=1', 'limit=abc', 'limit=0'].map((q) => get(`personalized book ${q}`, `/api/libraries/${books}/personalized?${q}`, 'user', discover('user'))),
  ...['sort=name', 'sort=name&desc=1', 'sort=numBooks&desc=1', 'sort=addedAt', 'sort=totalDuration&desc=1', 'sort=lastBookAdded', 'sort=lastBookUpdated', 'sort=random&limit=0'].map((q) => get(`series ${q}`, `/api/libraries/${books}/series?limit=10&${q}`, 'user')),
  ...['', '?limit=0', '?limit=1', '?limit=1&page=1', '?limit=abc'].map((q) => get(`series limit ${q || 'none'}`, `/api/libraries/${books}/series${q}`, 'root')),
  get('series include=rssfeed', `/api/libraries/${books}/series?limit=10&include=rssfeed`, 'root'),
  ...[`genres.${b64('Fiction')}`, `tags.${b64('adult')}`, `authors.${b64(authorId)}`, `narrators.${b64('Narrator Two')}`, 'progress.finished', 'progress.not-finished', 'progress.not-started', 'progress.in-progress', 'bogus'].flatMap((f) => (['user', 'tagged'] as Actor[]).map((as) => get(`series filter ${f.slice(0, 24)}`, `/api/libraries/${books}/series?limit=10&filter=${f}`, as))),
  ...actors.map((as) => get('series by id', `/api/libraries/${books}/series/${seriesId}`, as)),
  get('series by id include=progress,rssfeed', `/api/libraries/${books}/series/${seriesId}?include=progress,rssfeed`, 'user'),
  get('series by id other library (404)', `/api/libraries/${podcasts}/series/${seriesId}`, 'root'),
  get('series by id unknown (404)', `/api/libraries/${books}/series/${unknown}`, 'root'),
  get('series unknown library (404)', `/api/libraries/${unknown}/series`, 'user'),
  ...['?limit=1&page=0', '?limit=1&page=1', '?limit=0', '?limit=abc&page=0', '?limit=2&page=0&sort=name&desc=1', '?limit=2&page=0&sort=numBooks&desc=1', '?sort=numBooks', '?sort=lastFirst', '?sort=updatedAt&desc=1', '?sort=addedAt&limit=5&page=0&include=x'].map((q) => get(`authors ${q}`, `/api/libraries/${books}/authors${q}`, 'user')),
  ...['admin', 'tagged'].map((as) => get('authors paginated', `/api/libraries/${books}/authors?limit=10&page=0`, as as Actor)),
  get('authors podcast library', `/api/libraries/${podcasts}/authors`, 'root'),
  ...['?limit=0', '?limit=1', '?limit=1&page=1', '?limit=abc'].map((q) => get(`recent-episodes ${q}`, `/api/libraries/${podcasts}/recent-episodes${q}`, 'user')),
  get('recent-episodes unknown library (404)', `/api/libraries/${unknown}/recent-episodes`, 'user'),
  get('recent-episodes restricted library (403)', `/api/libraries/${podcasts}/recent-episodes`, 'restricted')
]
