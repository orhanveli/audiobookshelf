// Never loaded (`cases/pending/` is not discovered): an intended deviation (P2-R20, server/porting/users-auth.md). Legacy's
// `set(payload)` writes every attribute the progress body names; this server writes only the progress fields, so this case
// differs from legacy on purpose. The fixed behaviour is pinned by unit tests: `test/services/media-progress.test.ts` ("update
// ignores id, userId, ...") and `test/users-auth/progress.test.ts` (the route).
import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { ContractCase } from '../../src/types'

const db = new Database(path.resolve(import.meta.dir, '../../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const itemOf = (title: string) =>
  db.query<{ id: string; mediaId: string }, [string]>('SELECT li.id, li.mediaId FROM libraryItems li JOIN books b ON b.id = li.mediaId WHERE b.title = ?').get(title)!
const book1 = itemOf('Book 1').id // `user` has a progress row on it (row 0): the body updates it
const ebookMedia = itemOf('Ebook Only').mediaId
const adminId = db.query<{ id: string }, [string]>('SELECT id FROM users WHERE username = ?').get('admin')!.id
db.close()

export const meProgressAllowlistPending: ContractCase[] = [
  {
    name: 'me: progress body cannot write id, owner, media item or extraData',
    method: 'PATCH',
    path: `/api/me/progress/${book1}`,
    as: 'user',
    body: { currentTime: 6, duration: 20, id: 'forged', userId: adminId, mediaItemId: ebookMedia, mediaItemType: 'podcastEpisode', podcastId: 'forged', extraData: { forged: true }, createdAt: 1700000000000 },
    mutates: true,
    dbTables: ['mediaProgresses'],
    allow: ['/mediaProgresses/0/updatedAt' /* request time */]
  }
]
