import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { users } from '../../src/db/schema'
import { makeApp } from '../auth/helpers'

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

/** Ids of the fixture items, read from the legacy bodies captured for them. */
export const fixtureItemIds = () => ({
  solo: fixtureJson('item-book-solo.json').id as string,
  book1: fixtureJson('item-book-1.json').id as string,
  ebook: fixtureJson('item-ebook-only.json').id as string,
  podcast: fixtureJson('item-podcast.json').id as string
})

/** A fixture user as `authMiddleware` would set it (`root`, `admin`, `user`, `restricted`, `guest`, `tagged`). */
export async function fixtureUser(deps: Awaited<ReturnType<typeof makeApp>>['deps'], username: string) {
  const user = (await deps.db.select().from(users).where(eq(users.username, username)))[0]
  if (!user) throw new Error(`fixture user ${username} not found`)
  return user
}
