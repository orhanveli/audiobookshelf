import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { SocketCase } from '../src/types'

const db = new Database(path.resolve(import.meta.dir, '../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const books = db.query<{ id: string }, []>("SELECT id FROM libraries WHERE mediaType = 'book'").get()!.id
db.close()

export const socketCases: SocketCase[] = [
  {
    // The books library folder is `<media>/books`. Legacy scans the batch 10 s later, so the case has its own pair (`mutates`).
    name: 'sockets: watcher update queues a watcher-scan task',
    clients: { a: { as: 'admin' } },
    steps: [{ connect: 'a' }, { client: 'a', waitFor: 'init' }, { http: { method: 'POST', path: '/api/watcher/update', as: 'admin', body: { libraryId: books, path: '{{media}}/books/No Author/No Book/01.mp3', type: 'add' } } }, { client: 'a', waitFor: 'task_started' }],
    record: { a: ['task_started'] },
    mutates: true,
    allow: [
      // Random task id.
      '/a/0/args/0/id',
      // Wall clock.
      '/a/0/args/0/startedAt'
    ]
  }
]
