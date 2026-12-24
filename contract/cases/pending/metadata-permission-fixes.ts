import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { ContractCase } from '../../src/types'

/**
 * Pending by design (A7.1, ruling P2-R44): legacy's `GET /search/books?id=` looks the item up without the user's access check,
 * so an id hidden from the user answers like a visible one (its existence, and through an Audible `matchConfidence` its
 * duration). This server answers 404 `library item "<id>" not found`, as for a missing item. These cases can never match legacy;
 * they record the inputs. Pinned by `server/test/metadata/book-finder.test.ts`; row in `server/porting/metadata.md`.
 */
const db = new Database(path.resolve(import.meta.dir, '../../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const itemId = (title: string) => db.query<{ id: string }, [string]>('SELECT id FROM libraryItems WHERE title = ?').get(title)!.id
const book1 = itemId('Book 1') // tagged `adult`: hidden from `tagged`
const bookSolo = itemId('Book Solo') // explicit: hidden from `restricted`, `guest`, `tagged`
db.close()

export const cases: ContractCase[] = [
  { name: 'search: books, id of an item hidden from tagged (404)', method: 'GET', path: `/api/search/books?provider=custom-nope&title=a&id=${book1}`, as: 'tagged' },
  { name: 'search: books, id of an explicit item as guest (404)', method: 'GET', path: `/api/search/books?provider=custom-nope&title=a&id=${bookSolo}`, as: 'guest' }
]
