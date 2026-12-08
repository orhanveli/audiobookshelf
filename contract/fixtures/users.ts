// Test-only credentials for the contract fixture DB. Never reuse outside the fixture.
export const FIXTURE_USERS = {
  root: { username: 'root', password: 'contract-root-pw' },
  admin: { username: 'admin', password: 'contract-admin-pw' },
  user: { username: 'user', password: 'contract-user-pw' },
  restricted: { username: 'restricted', password: 'contract-restricted-pw' },
  guest: { username: 'guest', password: 'contract-guest-pw' },
  tagged: { username: 'tagged', password: 'contract-tagged-pw' }
} as const satisfies Record<'root' | 'admin' | 'user' | 'restricted' | 'guest' | 'tagged', { username: string; password: string }>

export const FIXTURE_API_KEY_NAME = 'contract-key'
