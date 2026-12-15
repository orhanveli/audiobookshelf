import type { Actor, ContractCase } from '../src/types'

// `settings` rows in rowid order: server-settings is row 0. It holds each server's own `version` (2.38.0 legacy, 2.39.0 next, by
// design), so the new server re-saves it at startup: its value and updatedAt differ on every run. What a PATCH saves is pinned by
// the response's `serverSettings` and by server/test/admin/settings.test.ts; the other rows are still compared.
const serverSettingsRow = ['/settings/0/value', '/settings/0/updatedAt']
const version = '/serverSettings/version' // 2.38.0 (legacy) vs 2.39.0 (next) by design
const saved = [...serverSettingsRow, version]
const actors: Actor[] = ['root', 'admin', 'user', 'restricted', 'guest', 'tagged', 'apikey', 'anon']
const patch = (body: unknown) => ({ method: 'PATCH' as const, path: '/api/settings', body })
const prefixes = (body: unknown) => ({ method: 'PATCH' as const, path: '/api/sorting-prefixes', body })
const sortingTables = ['books', 'podcasts', 'series', 'libraryItems', 'settings']

export const cases: ContractCase[] = [
  // PATCH /settings (MiscController.updateServerSettings)
  ...actors.filter((as) => !['root', 'admin', 'apikey'].includes(as)).map((as): ContractCase => ({ name: `settings: patch as ${as} (403/401)`, ...patch({ logLevel: 1 }), as })),
  // The fixture API key belongs to `admin`.
  { name: 'settings: patch as apikey', ...patch({ logLevel: 1 }), as: 'apikey', mutates: true, dbTables: ['settings'], allow: saved },
  // express.json (strict) refuses a JSON string: body-parser's 400 page before the handler.
  { name: 'settings: patch, malformed body (400)', ...patch('not an object'), as: 'admin' },
  { name: 'settings: patch logLevel', ...patch({ logLevel: 1 }), as: 'admin', mutates: true, dbTables: ['settings'], allow: saved },
  { name: 'settings: patch sortingIgnorePrefix', ...patch({ sortingIgnorePrefix: true }), as: 'root', mutates: true, dbTables: ['settings'], allow: saved },
  { name: 'settings: patch backupSchedule and several keys', ...patch({ backupSchedule: '30 1 * * *', backupsToKeep: 5, dateFormat: 'dd/MM/yyyy', language: 'de' }), as: 'admin', mutates: true, dbTables: ['settings'], allow: saved },
  { name: 'settings: patch allowedOrigins not an array (400)', ...patch({ allowedOrigins: 'https://app.example' }), as: 'admin', mutates: true, dbTables: ['settings'], allow: serverSettingsRow },
  { name: 'settings: patch allowIframe false with ALLOW_IFRAME=1 (400)', ...patch({ allowIframe: false }), as: 'admin', env: { ALLOW_IFRAME: '1' } },
  // Legacy compares with `==`: 0 counts as false.
  { name: 'settings: patch allowIframe 0 with ALLOW_IFRAME=1 (400)', ...patch({ allowIframe: 0 }), as: 'admin', env: { ALLOW_IFRAME: '1' } },
  // Non-patchable keys are dropped: nothing changes and nothing is saved (pinned in settings.test.ts).
  { name: 'settings: patch non-patchable keys ignored', ...patch({ tokenSecret: 'x', version: '0.0.1', authActiveAuthMethods: ['openid'], sortingPrefixes: ['x'] }), as: 'admin', mutates: true, dbTables: ['settings'], allow: saved },
  { name: 'settings: patch with unchanged values saves nothing', ...patch({ logLevel: 2, language: 'en-us' }), as: 'admin', mutates: true, dbTables: ['settings'], allow: saved },
  // An array body is an object to legacy's isObject; its index keys are not patchable.
  { name: 'settings: patch array body', ...patch([1, 2]), as: 'admin', mutates: true, dbTables: ['settings'], allow: saved },
  // `!==` on arrays: the same allowedOrigins still counts as a change and is saved.
  { name: 'settings: patch allowedOrigins', ...patch({ allowedOrigins: ['https://app.example'] }), as: 'admin', mutates: true, dbTables: ['settings'], allow: saved },
  // Live effect: CORS reads allowedOrigins per request, so the next request from that origin gets Access-Control-* headers.
  {
    name: 'settings: allowedOrigins applies at once (CORS)',
    method: 'GET',
    path: '/api/tasks',
    as: 'user',
    headers: { origin: 'https://app.example' },
    setup: [{ ...patch({ allowedOrigins: ['https://app.example'] }), as: 'admin' }]
  },
  {
    name: 'settings: allowedOrigins applies at once (CORS preflight)',
    method: 'OPTIONS',
    path: '/api/tasks',
    as: 'anon',
    headers: { origin: 'https://app.example' },
    setup: [{ ...patch({ allowedOrigins: ['https://app.example'] }), as: 'admin' }]
  },
  { name: 'settings: allowIframe applies at once (no CSP)', method: 'GET', path: '/ping', as: 'anon', setup: [{ ...patch({ allowIframe: true }), as: 'admin' }] },

  // PATCH /sorting-prefixes (MiscController.updateSortingPrefixes)
  { name: 'settings: sorting-prefixes as user (403)', ...prefixes({ sortingPrefixes: ['the'] }), as: 'user' },
  { name: 'settings: sorting-prefixes, missing (400)', ...prefixes({}), as: 'admin' },
  { name: 'settings: sorting-prefixes, empty array (400)', ...prefixes({ sortingPrefixes: [] }), as: 'admin' },
  { name: 'settings: sorting-prefixes, not an array (400)', ...prefixes({ sortingPrefixes: 'the' }), as: 'admin' },
  { name: 'settings: sorting-prefixes, only blanks and non-strings (400)', ...prefixes({ sortingPrefixes: ['  ', '', 3, null] }), as: 'admin' },
  // Trimmed, lowercased, deduplicated; "book" and "fixture" re-prefix two books and the podcast, "series" the series.
  {
    name: 'settings: sorting-prefixes update titles',
    ...prefixes({ sortingPrefixes: ['The', 'the', ' Book ', 'fixture', 'series', 7] }),
    as: 'admin',
    mutates: true,
    dbTables: sortingTables,
    allow: saved
  },
  // The default prefixes again: no title changes, rowsUpdated 0, but the setting is saved.
  { name: 'settings: sorting-prefixes unchanged titles', ...prefixes({ sortingPrefixes: ['the', 'a'] }), as: 'admin', mutates: true, dbTables: sortingTables, allow: saved }
]
