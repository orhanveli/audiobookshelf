// Parked socket case (P3-R6). Producer: the scanner area, task SC2 (library scan with cancel between items behind `ports.scan`);
// SC2 moves it into contract/sockets/scanner.ts. Never loaded until then (contract/cases/pending is not discovered).
// It pins the admin gate on `cancel_scan` (legacy `SocketAuthority.js:191-194`, `requireAdminSocket`): a user's cancel during a
// running scan is ignored, so the scan ends as completed, not canceled. The live case `sockets: cancel_scan: from a user, nothing
// emitted` cannot tell a gate from no gate, because with no scan running an admin's cancel emits nothing either.
// For SC2: the cancel must reach the server while the scan runs (if the fixture scan ends first, the case pins nothing), and the
// `allow` list below is a first guess from legacy `Task.toJSON`: confirm it with a run that strips every allow.
import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { SocketCase } from '../../../src/types'

const db = new Database(path.resolve(import.meta.dir, '../../../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const bookLibrary = db.query<{ id: string }, []>("SELECT id FROM libraries WHERE mediaType = 'book'").get()!.id
db.close()

export const socketCases: SocketCase[] = [
  {
    name: 'sockets: cancel_scan: from a user does not cancel a running scan',
    clients: { root: { as: 'root' }, user: { as: 'user' } },
    steps: [{ connect: 'root' }, { client: 'root', waitFor: 'init' }, { connect: 'user' }, { client: 'user', waitFor: 'init' }, { http: { method: 'POST', path: `/api/libraries/${bookLibrary}/scan`, as: 'root' } }, { client: 'root', waitFor: 'task_started' }, { client: 'user', emit: 'cancel_scan', args: [bookLibrary] }, { client: 'root', waitFor: 'task_finished', timeoutMs: 30000 }],
    record: { root: ['task_finished'] },
    mutates: true,
    allow: [
      // Random task id, and wall-clock start and end of the scan.
      '/root/0/args/0/id',
      '/root/0/args/0/startedAt',
      '/root/0/args/0/finishedAt'
    ]
  }
]
