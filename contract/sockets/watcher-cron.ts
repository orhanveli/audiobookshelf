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
  },
  {
    // The file does not exist, so nothing changes.
    name: 'sockets: watcher batch scans and finishes the task',
    clients: { a: { as: 'admin' } },
    steps: [
      { connect: 'a' },
      { client: 'a', waitFor: 'init' },
      { http: { method: 'POST', path: '/api/watcher/update', as: 'admin', body: { libraryId: books, path: '{{media}}/books/No Author/No Book/01.mp3', type: 'add' } } },
      { client: 'a', waitFor: 'task_started' },
      // The batch waits 10 s after the last event.
      { client: 'a', waitFor: 'task_finished', timeoutMs: 20000 }
    ],
    record: { a: ['task_started', 'task_finished', 'item_added', 'item_updated', 'items_added', 'items_updated'] },
    mutates: true,
    allow: [
      // Random task id.
      '/a/0/args/0/id',
      '/a/1/args/0/id',
      // Wall clock.
      '/a/0/args/0/startedAt',
      '/a/1/args/0/startedAt',
      '/a/1/args/0/finishedAt',
      '/a/1/args/0/data/scanResults/elapsed'
    ]
  }
]
