import type { ContractCase, ContractRequest } from '../src/types'

const create: ContractRequest = { method: 'POST', path: '/api/backups', as: 'admin' }
// The two servers create their backup at different instants: the id is the local minute, and the file name and both paths
// carry it; createdAt and datePretty are the creation time; the size differs by the server version, dates and SQLite pages.
const created = ['id', 'datePretty', 'fullPath', 'path', 'filename', 'fileSize', 'createdAt', 'serverVersion'].map((key) => `/backups/0/${key}`)
// The name is the id (minute) plus the extension.
const name = { 'content-disposition': '\\d{4}-\\d{2}-\\d{2}T\\d{4}' }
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
  { name: 'backups: list after the path change', method: 'GET', path: '/api/backups', as: 'admin', mutates: true, pairGroup: 'backups-path' }
]
