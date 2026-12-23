import { Database } from 'bun:sqlite'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ContractCase, ContractRequest } from '../src/types'

const create: ContractRequest = { method: 'POST', path: '/api/backups', as: 'admin' }
// The two servers create their backup at different instants: the id is the local minute, and the file name and both paths
// carry it; createdAt and datePretty are the creation time; the size differs by the server version, dates and SQLite pages.
const created = ['id', 'datePretty', 'fullPath', 'path', 'filename', 'fileSize', 'createdAt', 'serverVersion'].map((key) => `/backups/0/${key}`)
// The name is the id (minute) plus the extension.
const name = { 'content-disposition': '\\d{4}-\\d{2}-\\d{2}T\\d{4}' }
// A real, small backup: details `2020-01-01T0000`, `sqlite`, `1577836800000`, `2.38.0`, and an empty absdatabase.sqlite.
const tiny = readFileSync(join(import.meta.dir, '../fixtures/backups/tiny.audiobookshelf')).toString('base64')
const upload = { method: 'POST', path: '/api/backups/upload', as: 'admin' } as const
const fixture = new Database(join(import.meta.dir, '../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const everyTable = fixture.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all().map((t) => t.name)
fixture.close()
const modified = { 'last-modified': '.+' } // creation time

export const cases: ContractCase[] = [
  { ...create, name: 'backups: create as admin', mutates: true, allow: created },
  // Zip bytes differ (dates, SQLite pages), so the full download compares the headers with a HEAD, sizes masked, and the GET reads
  // the first four bytes (`PK\x03\x04`): status, headers and body are then equal.
  { name: 'backups: download as admin, headers', method: 'HEAD', path: '/api/backups/{{setup.0.backups.0.id}}/download', as: 'admin', setup: [create], headerMasks: { ...name, ...modified, 'content-length': '\\d+' } },
  { name: 'backups: download as admin', method: 'GET', path: '/api/backups/{{setup.0.backups.0.id}}/download', headers: { range: 'bytes=0-3' }, as: 'admin', setup: [create], headerMasks: { ...name, ...modified, 'content-range': '\\d+$' } },
  { name: 'backups: delete as admin', method: 'DELETE', path: '/api/backups/{{setup.0.backups.0.id}}', as: 'admin', setup: [create] },
  {
    name: 'backups: path change',
    method: 'PATCH',
    path: '/api/backups/path',
    body: { path: '{{media}}/backups-moved' },
    as: 'admin',
    setup: [create],
    mutates: true,
    pairGroup: 'backups-path',
    dbTables: ['settings'],
    // Each server's own version, re-saved at startup.
    dbMasks: { settings: ['"version":"[^"]*"'] },
    allow: ['/settings/0/updatedAt'] // the write time on each server
  },
  // The reload: the backup made in the old folder is no longer listed, the new location is.
  { name: 'backups: list after the path change', method: 'GET', path: '/api/backups', as: 'admin', mutates: true, pairGroup: 'backups-path' },
  // uploadBackup: the extension check (500 text), then the zip check (400 text).
  { ...upload, name: 'backups: upload a .zip', multipart: { files: [{ field: 'file', filename: 'x.zip', content: 'zip' }] } },
  { ...upload, name: 'backups: upload a file that is not a zip', multipart: { files: [{ field: 'file', filename: 'x.audiobookshelf', content: 'not a zip' }] } },
  // Traversal guard (`sanitizeFilename`): `fullPath` and the file show that it lands in the backup folder, not two levels up.
  {
    ...upload,
    name: 'backups: upload with a traversal name',
    multipart: { files: [{ field: 'file', filename: '../../x.audiobookshelf', contentBase64: tiny }] },
    mutates: true,
    files: ['<METADATA>/backups/....x.audiobookshelf']
  },
  {
    name: 'backups: apply as admin',
    method: 'GET',
    path: '/api/backups/{{setup.0.backups.0.id}}/apply',
    as: 'admin',
    setup: [create],
    mutates: true,
    dbTables: everyTable,
    dbMasks: {
      // The actors logged in on each server before the backup: random ids and tokens, login times.
      sessions: ['^[0-9a-f-]{36}$', '^eyJ.*', '^\\d{4}-.*'],
      // Each server's own version, saved at startup and again after the restore.
      settings: ['"version":"[^"]*"']
    },
    // Each server stamps its own version: legacy 2.38.0, this one 2.39.0, which also saves the fixture's settings row at startup.
    allow: ['/migrationsMeta/0/value', '/migrationsMeta/1/value', '/settings/0/updatedAt']
  }
]
