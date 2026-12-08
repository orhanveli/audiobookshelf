import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { makeApp } from '../auth/helpers'
import { useSortingPrefixes } from '../../src/lib/sorting'

/** A response legacy produced for the contract fixture, captured by `test/fixtures/capture-legacy-items.ts` (never edit by hand). */
export const fixtureJson = <T = any>(name: string): T => JSON.parse(readFileSync(join(import.meta.dir, '../fixtures', name), 'utf8'))

/** What `res.json` does to a value: `undefined` keys vanish. */
export const asJson = <T = any>(value: unknown): T => JSON.parse(JSON.stringify(value))

export const FIXTURE_SLUGS = ['book-solo', 'book-1', 'ebook-only', 'podcast'] as const
export type FixtureSlug = (typeof FIXTURE_SLUGS)[number]

/** The fixture item as `LibraryItemService.getExpandedById` loads it, next to the legacy bodies captured for it. Call inside a test (needs `useTempDir`). */
export async function loadFixtureItem(slug: FixtureSlug) {
  const expandedJson = fixtureJson(`item-${slug}.json`)
  const { deps } = await makeApp()
  const item = await deps.libraryItems.getExpandedById(expandedJson.id)
  if (!item) throw new Error(`fixture item ${slug} not found`)
  return { deps, item, expanded: expandedJson, plain: fixtureJson(`item-${slug}.plain.json`), minified: fixtureJson(`item-${slug}.minified.json`) }
}

/** Run a test body with the sorting prefixes serializers read (legacy `global.ServerSettings.sortingPrefixes`). */
export const withPrefixes = (prefixes: string[]) => useSortingPrefixes(() => prefixes)
