import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { Actor, ContractCase } from '../src/types'

// Fixture: email-settings (settings row 2) has one device, `Kindle` (adminOrUp). Book Solo is explicit, Book 1 is tagged
// `adult`: both hidden from `tagged`. Ebook Only has an ebook file, Book 1 none.
const db = new Database(path.resolve(import.meta.dir, '../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const itemIdOf = (title: string) => db.query<{ id: string }, [string]>('SELECT li.id FROM libraryItems li JOIN books b ON b.id = li.mediaId WHERE b.title = ?').get(title)!.id
const [bookSolo, book1] = [itemIdOf('Book Solo'), itemIdOf('Book 1')]
db.close()

// Row 0 (server-settings) is re-saved by each server at startup (see settings.ts); row 2's updatedAt is each server's write time.
const saved = ['/settings/0/value', '/settings/0/updatedAt', '/settings/2/updatedAt']
const nonAdmins: Actor[] = ['user', 'restricted', 'guest', 'tagged']
const send = (body: unknown, as: Actor = 'admin'): ContractCase => ({ name: '', method: 'POST', path: '/api/emails/send-ebook-to-device', body, as })
const guestDevice = { name: 'Everyone', email: 'everyone@example.com', availabilityOption: 'guestOrUp' }

export const cases: ContractCase[] = [
  { name: 'emails: get settings as admin', method: 'GET', path: '/api/emails/settings', as: 'admin' },
  { name: 'emails: get settings as root', method: 'GET', path: '/api/emails/settings', as: 'root' },
  // Legacy's adminMiddleware answers 404 to non-admins.
  ...nonAdmins.map((as): ContractCase => ({ name: `emails: get settings as ${as} (404)`, method: 'GET', path: '/api/emails/settings', as })),
  { name: 'emails: get settings as anon (401)', method: 'GET', path: '/api/emails/settings', as: 'anon' },

  {
    name: 'emails: patch settings',
    method: 'PATCH',
    path: '/api/emails/settings',
    // Port as a string, secure as a number, '' becomes null; devices are cleaned (bad availability, users dropped, invalid entry removed).
    body: {
      host: 'smtp.example.com',
      port: '587',
      secure: 0,
      user: 'mailer',
      pass: 'contract-pass',
      testAddress: '',
      fromAddress: 'abs@example.com',
      ereaderDevices: [{ name: 'Kobo', email: 'kobo@example.com', availabilityOption: 'bogus', users: ['x'] }, { name: 'No email' }, 'not a device']
    },
    as: 'admin',
    mutates: true,
    dbTables: ['settings'],
    allow: saved
  },
  { name: 'emails: patch settings, port not a number', method: 'PATCH', path: '/api/emails/settings', body: { port: 'abc', rejectUnauthorized: '' }, as: 'admin', mutates: true, dbTables: ['settings'], allow: saved },
  // ereaderDevices that is not an array is ignored; nothing else changes, nothing is saved.
  { name: 'emails: patch settings, devices not an array', method: 'PATCH', path: '/api/emails/settings', body: { ereaderDevices: 'x' }, as: 'admin', mutates: true, dbTables: ['settings'], allow: ['/settings/0/value', '/settings/0/updatedAt'] },
  { name: 'emails: patch settings as user (404)', method: 'PATCH', path: '/api/emails/settings', body: { host: 'x' }, as: 'user' },

  {
    name: 'emails: ereader devices',
    method: 'POST',
    path: '/api/emails/ereader-devices',
    body: { ereaderDevices: [{ name: 'Kindle', email: 'kindle@example.com', availabilityOption: 'specificUsers', users: [] }, guestDevice] },
    as: 'admin',
    mutates: true,
    dbTables: ['settings'],
    allow: saved
  },
  // Same list as stored: nothing to save.
  { name: 'emails: ereader devices unchanged', method: 'POST', path: '/api/emails/ereader-devices', body: { ereaderDevices: [{ name: 'Kindle', email: 'kindle@example.com', availabilityOption: 'adminOrUp' }] }, as: 'admin', mutates: true, dbTables: ['settings'], allow: ['/settings/0/value', '/settings/0/updatedAt'] },
  { name: 'emails: ereader devices not an array (400)', method: 'POST', path: '/api/emails/ereader-devices', body: { ereaderDevices: { name: 'x' } }, as: 'admin' },
  { name: 'emails: ereader devices missing (400)', method: 'POST', path: '/api/emails/ereader-devices', body: {}, as: 'admin' },
  { name: 'emails: ereader devices without email (400)', method: 'POST', path: '/api/emails/ereader-devices', body: { ereaderDevices: [{ name: 'x' }] }, as: 'admin' },
  { name: 'emails: ereader devices as user (404)', method: 'POST', path: '/api/emails/ereader-devices', body: { ereaderDevices: [] }, as: 'user' },

  { name: 'emails: test as user (404)', method: 'POST', path: '/api/emails/test', as: 'user' },

  // POST /send-ebook-to-device: no role check; device, then item, then ebook file.
  { ...send({ libraryItemId: book1, deviceName: 'Nope' }), name: 'emails: send ebook, unknown device (404)' },
  { ...send({ libraryItemId: book1, deviceName: 'Kindle' }, 'user'), name: 'emails: send ebook, device not available to user (403)' },
  { ...send({ libraryItemId: 'nope', deviceName: 'Kindle' }), name: 'emails: send ebook, unknown item (404)' },
  { ...send({ deviceName: 'Kindle' }), name: 'emails: send ebook, no item id (404)' },
  { ...send({ libraryItemId: book1, deviceName: 'Kindle' }), name: 'emails: send ebook, item without ebook (404)' },
  { ...send({ libraryItemId: 'x' }, 'anon'), name: 'emails: send ebook as anon (401)' },
  // A guestOrUp device (added in setup) lets `tagged` past the device check; the items are hidden from them.
  {
    ...send({ libraryItemId: book1, deviceName: 'Everyone' }, 'tagged'),
    name: 'emails: send ebook, tagged item hidden (403)',
    setup: [{ method: 'POST', path: '/api/emails/ereader-devices', body: { ereaderDevices: [guestDevice] }, as: 'admin' }],
    pairGroup: 'emails-guest-device'
  },
  {
    ...send({ libraryItemId: bookSolo, deviceName: 'Everyone' }, 'tagged'),
    name: 'emails: send ebook, explicit item hidden (403)',
    setup: [{ method: 'POST', path: '/api/emails/ereader-devices', body: { ereaderDevices: [guestDevice] }, as: 'admin' }],
    pairGroup: 'emails-guest-device'
  }
]
