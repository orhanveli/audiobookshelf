import { expect, test } from 'vitest'
import { isValidRedirectURI } from './redirect-uri'

// The same lists are in server/test/users-auth/auth-settings.test.ts: both sides must accept the same URIs.
const ACCEPTED = [
  // what legacy accepts (MiscController.js:726)
  'audiobookshelf://oauth',
  'abs://login/callback',
  'https://example.com/a/b.c-d_e/',
  'a://b//',
  'a://b/',
  'A_1://x.y-z',
  // upstream #5717: RFC 3986 schemes and the RFC 8252 private-use form
  'com.example.app:/oauth2redirect/example-provider',
  'com.example.app:/callback',
  'com.example.app://callback',
  'my-app+dev://host.example/path/x',
  'com.google.android.wear:/3p_auth/com.example.app'
]
const REFUSED = [
  'a://',
  '://b',
  'a:',
  'a:/',
  'a:b',
  'a:///b',
  'a:////b',
  'a://b?x=1',
  'a:/b?x=1',
  'a://b/c d',
  'a://b/c#',
  'a:/b#c',
  'a b://c',
  'a://b/é',
  '*',
  '',
  'com.example.app:/a\n',
  '-a://b',
  '.a:/b',
  // a web address needs its host
  'https:/example.com/callback',
  'HTTP:/example.com',
  // schemes that run script or read local data
  ...['javascript', 'JavaScript', 'vbscript', 'data', 'file', 'blob', 'about', 'filesystem', 'view-source', 'jar'].flatMap((scheme) => [`${scheme}:x`, `${scheme}:/x`, `${scheme}://x/y`]),
  'javascript:alert(1)',
  'data:text/html,x',
  'file:///etc/passwd',
  'file:/etc/passwd'
]

test.each(ACCEPTED)('accepts %j', (uri) => expect(isValidRedirectURI(uri)).toBe(true))
test.each(REFUSED)('refuses %j', (uri) => expect(isValidRedirectURI(uri)).toBe(false))

test('a long run of slashes before a bad character is refused at once', () => {
  const start = performance.now()
  expect(isValidRedirectURI('a://b' + '/'.repeat(5000) + '!')).toBe(false)
  expect(performance.now() - start).toBeLessThan(50)
})
