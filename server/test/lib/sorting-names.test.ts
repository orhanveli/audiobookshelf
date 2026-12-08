import { describe, expect, test } from 'bun:test'
import { nameToLastFirst } from '../../src/lib/parse-full-name'
import { stripAllTags } from '../../src/lib/sanitize'
import { getTitleIgnorePrefix, getTitlePrefixAtEnd } from '../../src/lib/sorting'

// @ts-expect-error legacy CommonJS, no types
const legacyNames = (await import('../../../legacy/server/utils/parsers/parseNameString')) as { nameToLastFirst(name: string): string }
// @ts-expect-error legacy CommonJS, no types
const legacyUtils = (await import('../../../legacy/server/utils/index')) as { getTitleIgnorePrefix(t: string): string; getTitlePrefixAtEnd(t: string): string }
// @ts-expect-error legacy CommonJS, no types
const legacySanitizer = (await import('../../../legacy/server/utils/htmlSanitizer')) as { stripAllTags(html: unknown, decode?: boolean): string }

describe('lib/sorting (legacy utils/index.js getTitleIgnorePrefix, getTitlePrefixAtEnd)', () => {
  const titles = ['The Hobbit', 'the hobbit', 'A Tale', 'An Apple', 'Theodore', 'The', 'The ', '', 'a b', 'Les Misérables', 'THE END']
  const prefixSets = [['the'], ['the', 'a'], ['les', 'the', 'a'], []]

  test('equal legacy for every title and prefix list', () => {
    for (const prefixes of prefixSets) {
      ;(globalThis as any).ServerSettings = { sortingPrefixes: prefixes }
      for (const title of titles) {
        expect(getTitleIgnorePrefix(title, prefixes)).toBe(legacyUtils.getTitleIgnorePrefix(title))
        expect(getTitlePrefixAtEnd(title, prefixes)).toBe(legacyUtils.getTitlePrefixAtEnd(title))
      }
    }
  })

  test('null and undefined titles: no prefix, same value back', () => {
    expect(getTitleIgnorePrefix(null, ['the'])).toBe('')
    expect(getTitlePrefixAtEnd(null, ['the'])).toBeNull()
    expect(getTitlePrefixAtEnd(undefined, ['the'])).toBeUndefined()
  })
})

describe('lib/parse-full-name nameToLastFirst (legacy parseNameString.nameToLastFirst)', () => {
  test('equal legacy for a spread of names', () => {
    const names = ['Jon Smith', 'Jane Q Doe', 'Madonna', 'Smith, Jon', 'Ludwig von Mises', 'JOHN SMITH', 'john smith', 'Dr. Jon Smith Jr.', 'Jon "JJ" Smith', 'Mary Jane Watson-Parker', 'J. R. R. Tolkien', 'Anne de la Cruz', 'Jon Smith Sr', 'Dr Jane Doe PhD', 'Ursula K. Le Guin', 'Jon Smith, Jane Smith', 'x', '  Jon   Smith  ', 'Sir Terry Pratchett', 'Edgar Allan Poe III']
    for (const name of names) expect(nameToLastFirst(name)).toBe(legacyNames.nameToLastFirst(name))
  })
})

describe('lib/sanitize stripAllTags (legacy htmlSanitizer.stripAllTags)', () => {
  test('equal legacy, with and without entity decoding', () => {
    const inputs = ['<p>Fish &amp; <b>chips</b></p>', 'a &lt; b &gt; c', '&eacute;t&eacute; &nbsp;x', 'plain', '&unknown; &amp', '<script>x()</script>y', '']
    for (const html of inputs) {
      expect(stripAllTags(html)).toBe(legacySanitizer.stripAllTags(html))
      expect(stripAllTags(html, false)).toBe(legacySanitizer.stripAllTags(html, false))
    }
    expect(stripAllTags(null)).toBe('')
  })
})
