import { expect, spyOn, test } from 'bun:test'
import { logger } from '../../src/lib/logger'
import { validateUrl } from '../../src/lib/validate-url'

test('validateUrl: legacy utils.validateUrl, the normalized URL or null', () => {
  const error = spyOn(logger, 'error').mockImplementation(() => {})
  expect(validateUrl('HTTP://Example.test:80/a b?x=1')).toBe('http://example.test/a%20b?x=1')
  expect(validateUrl('https://provider.test')).toBe('https://provider.test/')
  // Not a string, or empty: null without a log line
  for (const raw of [undefined, null, '', 0, 42, ['http://a.test'], { href: 'http://a.test' }]) expect(validateUrl(raw)).toBeNull()
  expect(error).not.toHaveBeenCalled()
  // A string that does not parse: null, logged with the error
  expect(validateUrl('not a url')).toBeNull()
  expect(error.mock.calls.map((c) => c[0])).toEqual(['Invalid URL "not a url"'])
  error.mockRestore()
})
