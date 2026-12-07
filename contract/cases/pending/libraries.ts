// NOT registered in cases/index.ts: each needs routes that are Plan 2 scope. Register a case when its route exists.
import type { ContractCase } from '../../src/types'

const books = '379af2fa-e5c0-4e75-9552-b427a18f85b5' // fixture "Books" library id

export const librariesPending: ContractCase[] = [
  // Legacy also registers POST on /libraries and PATCH, DELETE on /libraries/:id, so Express answers
  // `Allow: GET,HEAD,POST` and `GET,HEAD,PATCH,DELETE`; this server lists only the routes it has (`GET,HEAD`).
  // Both match once the write routes are ported, registered in legacy order.
  { name: 'libraries: OPTIONS list as user', method: 'OPTIONS', path: '/api/libraries', as: 'user' },
  { name: 'libraries: OPTIONS one as user', method: 'OPTIONS', path: `/api/libraries/${books}`, as: 'user' },
  // Plan 2's libraries worker: stats come from libraryItemsBookFilters / libraryItemsPodcastFilters.
  { name: 'libraries: list include=stats', method: 'GET', path: '/api/libraries?include=stats', as: 'user' },
  { name: 'libraries: get include=filterdata', method: 'GET', path: `/api/libraries/${books}?include=filterdata`, as: 'user' }
]
