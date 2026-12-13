import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { Actor, ContractCase } from '../src/types'

// Ids come from the committed fixture so a rebuilt fixture keeps the cases valid.
const db = new Database(path.resolve(import.meta.dir, '../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const itemOf = (title: string) =>
  db.query<{ id: string }, [string, string]>('SELECT li.id FROM libraryItems li LEFT JOIN books b ON b.id = li.mediaId LEFT JOIN podcasts p ON p.id = li.mediaId WHERE b.title = ? OR p.title = ?').get(title, title)!.id
const bookSolo = itemOf('Book Solo') // explicit; `user`'s bookmarks, finished progress and a session
const book1 = itemOf('Book 1') // tag `adult`, hidden from `tagged`; `user`'s in-progress book
const podcast = itemOf('Fixture Podcast') // not in `restricted`'s library
const episodeOne = db.query<{ id: string }, [string]>('SELECT id FROM podcastEpisodes WHERE title = ?').get('Episode One')!.id // `user` has a session and progress on it
db.close()

const unknown = '00000000-0000-4000-8000-000000000000'
const actors: Actor[] = ['root', 'admin', 'user', 'restricted', 'guest', 'tagged', 'apikey', 'anon']
const perActor = (label: string, p: string, extra: Partial<ContractCase> = {}): ContractCase[] =>
  actors.map((as) => ({ name: `me: ${label} as ${as}`, method: 'GET', path: p, as, ...extra }))

// The session each actor's login created in this run: its id and times are per server.
const loginSession = ['/sessions/0/id', '/sessions/0/createdAt', '/sessions/0/updatedAt'] // random uuid and login time per server
// Logins in earlier read-only cases (auth.ts) add sessions to the shared pair; a fresh pair holds only the harness login and the fixture's.
const sessionsPair = { mutates: true, pairGroup: 'me: sessions' } as const

export const cases: ContractCase[] = [
  ...perActor('get current user', '/api/me'),

  // `user` holds the login session and the fixture's own session, newest first; `current` comes from x-refresh-token.
  ...actors.map((as): ContractCase => ({
    name: `me: sessions as ${as}`,
    method: 'GET',
    path: '/api/me/sessions',
    as,
    ...(as !== 'anon' && as !== 'apikey' && { headers: { 'x-refresh-token': '{{refreshToken}}' } }),
    allow: loginSession,
    ...sessionsPair
  })),
  { name: 'me: sessions without refresh token as user (none current)', method: 'GET', path: '/api/me/sessions', as: 'user', allow: loginSession, ...sessionsPair },
  { name: 'me: sessions second page as user', method: 'GET', path: '/api/me/sessions?itemsPerPage=1&page=1', as: 'user', ...sessionsPair },
  { name: 'me: sessions, non-numeric page and zero itemsPerPage as user', method: 'GET', path: '/api/me/sessions?page=abc&itemsPerPage=0', as: 'user', allow: loginSession, ...sessionsPair },
  { name: 'me: sessions paging as guest (empty)', method: 'GET', path: '/api/me/sessions?page=2&itemsPerPage=5', as: 'guest', ...sessionsPair },

  ...perActor('all progress', '/api/me/progress'),
  ...perActor('all bookmarks', '/api/me/bookmarks'),

  { name: 'me: bookmarks for own item as user', method: 'GET', path: `/api/me/bookmarks/${bookSolo}`, as: 'user' },
  { name: 'me: bookmarks for item without bookmarks as admin', method: 'GET', path: `/api/me/bookmarks/${book1}`, as: 'admin' },
  { name: 'me: bookmarks for hidden item as tagged (403)', method: 'GET', path: `/api/me/bookmarks/${book1}`, as: 'tagged' },
  { name: 'me: bookmarks for explicit item as restricted (403)', method: 'GET', path: `/api/me/bookmarks/${bookSolo}`, as: 'restricted' },
  { name: 'me: bookmarks for unknown item as user (404)', method: 'GET', path: `/api/me/bookmarks/${unknown}`, as: 'user' },
  // Every actor on one book (explicit: restricted and tagged get 403, anon 401).
  ...perActor('bookmarks for Book Solo', `/api/me/bookmarks/${bookSolo}`),

  ...perActor('listening sessions', '/api/me/listening-sessions'),
  { name: 'me: listening sessions first page of one as user', method: 'GET', path: '/api/me/listening-sessions?itemsPerPage=1&page=0', as: 'user' },
  { name: 'me: listening sessions second page of two as user', method: 'GET', path: '/api/me/listening-sessions?itemsPerPage=2&page=1', as: 'user' },
  { name: 'me: listening sessions, non-numeric paging as user', method: 'GET', path: '/api/me/listening-sessions?itemsPerPage=x&page=y', as: 'user' },

  { name: 'me: item listening sessions for a book as user', method: 'GET', path: `/api/me/item/listening-sessions/${bookSolo}`, as: 'user' },
  { name: 'me: item listening sessions for an episode as user', method: 'GET', path: `/api/me/item/listening-sessions/${podcast}/${episodeOne}?itemsPerPage=1`, as: 'user' },
  { name: 'me: item listening sessions for an episode as admin (none)', method: 'GET', path: `/api/me/item/listening-sessions/${podcast}/${episodeOne}`, as: 'admin' },
  { name: 'me: item listening sessions for a podcast without episode as user (404)', method: 'GET', path: `/api/me/item/listening-sessions/${podcast}`, as: 'user' },
  { name: 'me: item listening sessions for an unknown episode as user (404)', method: 'GET', path: `/api/me/item/listening-sessions/${podcast}/${unknown}`, as: 'user' },
  { name: 'me: item listening sessions for an unknown item as user (404)', method: 'GET', path: `/api/me/item/listening-sessions/${unknown}`, as: 'user' },
  { name: 'me: item listening sessions for a hidden item as tagged (403)', method: 'GET', path: `/api/me/item/listening-sessions/${book1}`, as: 'tagged' },
  { name: 'me: item listening sessions for another library as restricted (403)', method: 'GET', path: `/api/me/item/listening-sessions/${podcast}/${episodeOne}`, as: 'restricted' },
  ...perActor('item listening sessions for Book Solo', `/api/me/item/listening-sessions/${bookSolo}`),
  // A book ignores the episode id: legacy looks the episode up, but only a podcast needs it.
  { name: 'me: item listening sessions for a book with an episode id as user', method: 'GET', path: `/api/me/item/listening-sessions/${bookSolo}/${episodeOne}`, as: 'user' },

  ...perActor('listening stats', '/api/me/listening-stats'),

  { name: 'me: progress for a book as user', method: 'GET', path: `/api/me/progress/${book1}`, as: 'user' },
  { name: 'me: progress for an episode as user', method: 'GET', path: `/api/me/progress/${podcast}/${episodeOne}`, as: 'user' },
  // Without the episode id legacy returns the first progress row of the item, an episode's included.
  { name: 'me: progress for a podcast without episode as user', method: 'GET', path: `/api/me/progress/${podcast}`, as: 'user' },
  { name: 'me: progress for an unknown episode as user (404)', method: 'GET', path: `/api/me/progress/${podcast}/${unknown}`, as: 'user' },
  { name: 'me: progress for an unknown item as user (404)', method: 'GET', path: `/api/me/progress/${unknown}`, as: 'user' },
  ...actors.filter((as) => as !== 'user').map((as): ContractCase => ({ name: `me: progress for a book as ${as}`, method: 'GET', path: `/api/me/progress/${book1}`, as })),

  ...perActor('items in progress', '/api/me/items-in-progress'),
  { name: 'me: items in progress, limit 1 as user', method: 'GET', path: '/api/me/items-in-progress?limit=1', as: 'user' },
  { name: 'me: items in progress, limit 0 means 25 as user', method: 'GET', path: '/api/me/items-in-progress?limit=0', as: 'user' },
  { name: 'me: items in progress, non-numeric limit as user', method: 'GET', path: '/api/me/items-in-progress?limit=abc', as: 'user' },

  ...perActor('stats for 2026', '/api/me/stats/year/2026'),
  { name: 'me: stats for 2025 as user (empty year)', method: 'GET', path: '/api/me/stats/year/2025', as: 'user' },
  { name: 'me: stats for a non-numeric year as user (400)', method: 'GET', path: '/api/me/stats/year/abc', as: 'user' },
  { name: 'me: stats for 1999 as user (400)', method: 'GET', path: '/api/me/stats/year/1999', as: 'user' },
  { name: 'me: stats for 10000 as user (400)', method: 'GET', path: '/api/me/stats/year/10000', as: 'user' },

  ...actors.map(
    (as): ContractCase => ({
      name: `me: authorize as ${as}`,
      method: 'POST',
      path: '/api/authorize',
      as,
      allow: ['/serverSettings/version'] // legacy 2.38.0 vs next 2.39.0 by design
    })
  )
]
