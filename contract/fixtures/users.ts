// Test-only credentials for the contract fixture DB. Never reuse outside the fixture.
export const FIXTURE_USERS = {
  root: { username: 'root', password: 'contract-root-pw' },
  admin: { username: 'admin', password: 'contract-admin-pw' },
  user: { username: 'user', password: 'contract-user-pw' },
  restricted: { username: 'restricted', password: 'contract-restricted-pw' },
  guest: { username: 'guest', password: 'contract-guest-pw' }
} as const satisfies Record<'root' | 'admin' | 'user' | 'restricted' | 'guest', { username: string; password: string }>

export const FIXTURE_API_KEY_NAME = 'contract-key'

// Library folder paths are stored in the fixture DB with this exact prefix (also in data/media-root.txt).
// The harness copies the media to a temp dir and rewrites this prefix in every TEXT column of its temp DB copy.
// Must be symlink-free at build time: legacy scans with realpath, so macOS's /tmp (-> /private/tmp) breaks scanning.
export const FIXTURE_MEDIA_ROOT_AT_BUILD = '/private/tmp/abs-contract-media'

// Every absolute root the legacy build stored in the fixture (also written to data/build-roots.json).
// The harness rewrites each of these prefixes in every TEXT column of its temp DB copy.
export const FIXTURE_BUILD_ROOTS = {
  media: FIXTURE_MEDIA_ROOT_AT_BUILD,
  config: '/private/tmp/abs-contract-build/config',
  metadata: '/private/tmp/abs-contract-build/metadata'
} as const
