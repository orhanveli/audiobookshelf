import { describe, expect, spyOn, test } from 'bun:test'
import { generateOpml, parseOpml } from '../../src/lib/opml'
import legacy from '../fixtures/podcast-opml.json'
import { OPML_PODCASTS, OPML_TEXT } from './opml-podcasts'

describe('parseOpml (legacy utils/parsers/parseOPML.js)', () => {
  test('finds the rss outlines at any depth, title falling back to text, and logs the one without xmlUrl', () => {
    const errors = spyOn(console, 'error').mockImplementation(() => {})
    try {
      expect(parseOpml(OPML_TEXT)).toEqual(legacy.parsed)
      expect(errors.mock.calls.map((c) => c[1])).toEqual(['[parseOPML] Invalid opml outline tag has no xmlurl attribute'])
    } finally {
      errors.mockRestore()
    }
  })

  test('text without outlines gives no feeds', () => {
    expect(parseOpml('plain text')).toEqual([])
  })
})

describe('generateOpml (legacy utils/generators/opmlGenerator.js)', () => {
  test('the same bytes as legacy, double escaping and all', () => {
    expect(generateOpml(OPML_PODCASTS)).toBe(legacy.podcasts)
  })

  test('no podcasts: an empty body, as legacy', () => {
    expect(generateOpml([])).toBe(legacy.empty)
  })
})
