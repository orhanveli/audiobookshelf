import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { Actor, ContractCase } from '../src/types'

const db = new Database(path.resolve(import.meta.dir, '../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const books = db.query<{ id: string }, []>("SELECT id FROM libraries WHERE mediaType = 'book'").get()!.id
db.close()

const actors: Actor[] = ['root', 'admin', 'user', 'restricted', 'guest', 'tagged', 'apikey', 'anon']
const cron = (body: unknown, as: Actor = 'user'): ContractCase => ({ name: '', method: 'POST', path: '/api/validate-cron', body, as })
const watcher = (body: unknown, as: Actor = 'admin'): ContractCase => ({ name: '', method: 'POST', path: '/api/watcher/update', body, as })

export const cases: ContractCase[] = [
  // GET /tasks: any signed-in user; nothing runs, so the task list and the embed queue are empty on both.
  ...actors.map((as): ContractCase => ({ name: `misc: tasks as ${as}`, method: 'GET', path: '/api/tasks', as })),
  { name: 'misc: tasks include=queue', method: 'GET', path: '/api/tasks?include=queue', as: 'user' },
  { name: 'misc: tasks include=other,queue', method: 'GET', path: '/api/tasks?include=other,queue', as: 'admin' },
  // `include[]=` is an array to qs: legacy's `.split` throws synchronously and Express answers its 500 page.
  { name: 'misc: tasks include array (500)', method: 'GET', path: '/api/tasks?include[]=queue', as: 'user' },

  // POST /validate-cron: no role check.
  { ...cron({ expression: '0 1 * * *' }), name: 'misc: validate-cron valid' },
  { ...cron({ expression: '*/15 * * * * *' }, 'guest'), name: 'misc: validate-cron valid six fields as guest' },
  { ...cron({ expression: '0 25 * * *' }), name: 'misc: validate-cron invalid (400)' },
  { ...cron({ expression: 'not a cron' }), name: 'misc: validate-cron garbage (400)' },
  { ...cron({ expression: 5 }), name: 'misc: validate-cron number (400)' },
  { ...cron({}), name: 'misc: validate-cron missing (400)' },
  { ...cron({ expression: '0 1 * * *' }, 'anon'), name: 'misc: validate-cron as anon (401)' },

  // POST /watcher/update
  { ...watcher({ libraryId: books, path: '/media/new-book', type: 'add' }), name: 'misc: watcher add' },
  { ...watcher({ libraryId: books, path: '/media/old-book', type: 'unlink' }, 'root'), name: 'misc: watcher unlink as root' },
  { ...watcher({ libraryId: books, path: '/media/new', oldPath: '/media/old', type: 'rename' }), name: 'misc: watcher rename' },
  { ...watcher({ libraryId: books, path: '/media/new', type: 'rename' }), name: 'misc: watcher rename without oldPath (400)' },
  { ...watcher({ libraryId: books, path: '/media/new', type: 'move' }), name: 'misc: watcher bad type (400)' },
  { ...watcher({ libraryId: books, type: 'add' }), name: 'misc: watcher missing path (400)' },
  { ...watcher({ libraryId: books, path: '/media/new-book', type: 'add' }, 'user'), name: 'misc: watcher as user (403)' }
]
