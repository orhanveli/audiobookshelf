import { Database } from 'bun:sqlite'
import { fileURLToPath } from 'node:url'
import type { Page } from '@playwright/test'
import type { ParityRoute } from '../types.ts'

// The contract fixture's podcast library and its one podcast ("Fixture Podcast", no RSS feed URL, two episodes),
// read at load so a fixture rebuild does not break the routes.
const db = new Database(fileURLToPath(new URL('../../../../contract/fixtures/data/config/absdatabase.sqlite', import.meta.url)), { readonly: true })
const one = <T>(sql: string) => {
  const row = db.query(sql).get() as T | null
  if (!row) throw new Error(`parity podcasts: the fixture has no row for ${sql}`)
  return row
}
const { id: LIBRARY_ID } = one<{ id: string }>("SELECT id FROM libraries WHERE mediaType = 'podcast' ORDER BY displayOrder LIMIT 1")
const { id: ITEM_ID } = one<{ id: string }>(`SELECT id FROM libraryItems WHERE libraryId = '${LIBRARY_ID}' AND mediaType = 'podcast' ORDER BY createdAt LIMIT 1`)
db.close()
const FEED_URL = 'https://feeds.example.invalid/fixture.xml'

// The fixture server has no internet: search, feed and OPML answers are the same fixed JSON in both apps.
const searchResults = [
  { id: 1001, artistId: 2001, title: 'Fixture Podcast', artistName: 'Fixture Artist', description: '', descriptionPlain: '', releaseDate: '2024-01-01T00:00:00Z', genres: ['Technology', 'News'], cover: null, trackCount: 2, feedUrl: FEED_URL, pageUrl: 'https://podcasts.example.invalid/1001', explicit: false },
  { id: 1002, artistId: 2002, title: 'Another Show', artistName: 'Someone Else', description: '', descriptionPlain: '', releaseDate: '2023-06-01T00:00:00Z', genres: ['Comedy'], cover: null, trackCount: 120, feedUrl: 'https://feeds.example.invalid/another.xml', pageUrl: 'https://podcasts.example.invalid/1002', explicit: true }
]
const feedEpisode = (n: number, publishedAt: number, extra: Record<string, unknown> = {}) => ({
  title: `Episode ${['One', 'Two', 'Three'][n - 1]}`,
  subtitle: n === 3 ? 'A new episode only in the feed' : '',
  description: '',
  pubDate: new Date(publishedAt).toUTCString(),
  publishedAt,
  episodeType: n === 3 ? 'bonus' : 'full',
  season: '',
  episode: String(n),
  author: '',
  duration: '',
  durationSeconds: 120,
  explicit: '',
  enclosure: { url: `https://cdn.example.invalid/ep${n}.mp3`, type: 'audio/mpeg', length: String(n * 1_000_000) },
  ...extra
})
const feed = {
  podcast: {
    metadata: { image: null, categories: ['Technology'], feedUrl: FEED_URL, description: 'A fixture feed', descriptionPlain: 'A fixture feed', type: 'episodic', title: 'Fixture Feed', language: 'en', explicit: 'no', author: 'Feed Author' },
    episodes: [feedEpisode(1, Date.UTC(2024, 0, 1)), feedEpisode(2, Date.UTC(2024, 1, 1)), feedEpisode(3, Date.UTC(2024, 2, 1))]
  }
}
const download = (id: string, title: string, extra: Record<string, unknown> = {}) => ({
  id,
  episodeDisplayTitle: title,
  url: `https://cdn.example.invalid/${id}.mp3`,
  libraryItemId: ITEM_ID,
  libraryId: LIBRARY_ID,
  isFinished: false,
  failed: false,
  appendRandomId: false,
  startedAt: null,
  createdAt: 0,
  finishedAt: null,
  podcastTitle: 'Fixture Podcast',
  podcastExplicit: false,
  season: null,
  episode: null,
  episodeType: 'full',
  publishedAt: null,
  guid: null,
  ...extra
})
const opml = '<?xml version="1.0"?><opml version="1.0"><body><outline text="Fixture Feed" type="rss" xmlUrl="https://feeds.example.invalid/fixture.xml" /><outline text="Another Show" type="rss" xmlUrl="https://feeds.example.invalid/another.xml" /></body></opml>'

const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })

async function settle(page: Page) {
  await page.waitForLoadState('networkidle')
  await page.mouse.move(0, 0)
  // Hover styles and menus settle once no animation is left running (run.ts turns transitions off).
  await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running'))
}

async function search(page: Page, text: string) {
  await page.route('**/api/search/podcast?*', (route) => route.fulfill(json(searchResults)))
  await page.route('**/api/podcasts/feed', (route) => route.fulfill(json(feed)))
  const input = page.locator('input[type="search"]')
  await input.fill(text)
  await input.press('Enter')
  await settle(page)
}

/** Reloads the page with fixed answers for the download queue: one running download and two queued. */
async function withQueuedDownloads(page: Page) {
  const queue = { currentDownload: download('d0', 'Episode Three', { season: '1', episode: '3', episodeType: 'bonus' }), queue: [download('d1', 'Episode Four', { episode: '4' }), download('d2', 'Episode Five', { episode: '5', episodeType: 'trailer' })] }
  await page.route('**/api/libraries/*/episode-downloads', (route) => route.fulfill(json(queue)))
  await page.reload()
  await page.getByText('Episode Five').first().waitFor()
  await settle(page)
}

/**
 * Item page steps (find episodes, edit and remove an episode). The fixture podcast has no feed URL, so the item answer
 * gets one and the feed is the fixed JSON. A step that fails fails the route in both apps.
 */
const onItemPage = (step: (page: Page) => Promise<void>) => async (page: Page) => {
  await page.route(new RegExp(`/api/items/${ITEM_ID}(\\?|$)`), async (route) => {
    const response = await route.fetch()
    const item = await response.json()
    item.media.metadata.feedUrl = FEED_URL
    await route.fulfill({ response, json: item })
  })
  await page.route('**/api/podcasts/feed', (route) => route.fulfill(json(feed)))
  await page.reload()
  await settle(page)
  await step(page)
  await settle(page)
}

const editButton = (page: Page) => page.locator('button:has(span.material-symbols:text-is("edit")):visible').first()

export const routes: ParityRoute[] = [
  { name: 'podcast-latest', path: `/library/${LIBRARY_ID}/podcast/latest`, actor: 'root' },
  {
    name: 'podcast-view-episode',
    path: `/library/${LIBRARY_ID}/podcast/latest`,
    actor: 'root',
    prepare: async (page) => {
      await page.getByText('Episode Two', { exact: true }).first().click()
      await page.getByRole('dialog').waitFor()
      await settle(page)
    }
  },
  { name: 'podcast-search-empty', path: `/library/${LIBRARY_ID}/podcast/search`, actor: 'root' },
  { name: 'podcast-search-results', path: `/library/${LIBRARY_ID}/podcast/search`, actor: 'root', prepare: (page) => search(page, 'fixture') },
  {
    name: 'podcast-search-no-results',
    path: `/library/${LIBRARY_ID}/podcast/search`,
    actor: 'root',
    prepare: async (page) => {
      await page.route('**/api/search/podcast?*', (route) => route.fulfill(json([])))
      const input = page.locator('input[type="search"]')
      await input.fill('nothing here')
      await input.press('Enter')
      await settle(page)
    }
  },
  {
    name: 'podcast-new-modal',
    path: `/library/${LIBRARY_ID}/podcast/search`,
    actor: 'root',
    prepare: async (page) => {
      await search(page, 'another')
      await page.getByText('Someone Else').first().click()
      await page.getByRole('dialog').waitFor()
      await settle(page)
    }
  },
  {
    name: 'podcast-opml-modal',
    path: `/library/${LIBRARY_ID}/podcast/search`,
    actor: 'root',
    prepare: async (page) => {
      await page.route('**/api/podcasts/opml/parse', (route) => route.fulfill(json({ feeds: [{ title: 'Fixture Feed', feedUrl: FEED_URL }, { feedUrl: 'https://feeds.example.invalid/another.xml' }] })))
      await page.locator('input[type="file"]').setInputFiles({ name: 'feeds.opml', mimeType: 'text/xml', buffer: Buffer.from(opml) })
      await page.getByRole('dialog').waitFor()
      await settle(page)
    }
  },
  { name: 'podcast-download-queue-empty', path: `/library/${LIBRARY_ID}/podcast/download-queue`, actor: 'root' },
  { name: 'podcast-download-queue', path: `/library/${LIBRARY_ID}/podcast/download-queue`, actor: 'root', prepare: withQueuedDownloads },
  {
    name: 'podcast-episode-feed',
    path: `/item/${ITEM_ID}`,
    actor: 'root',
    prepare: onItemPage(async (page) => {
      await page.locator('button[aria-label="Find Episodes"]').click({ timeout: 5000 })
      await page.getByRole('dialog').waitFor({ timeout: 5000 })
    })
  },
  {
    name: 'podcast-edit-episode-details',
    path: `/item/${ITEM_ID}`,
    actor: 'root',
    prepare: onItemPage(async (page) => {
      await editButton(page).click({ timeout: 5000 })
      await page.getByRole('dialog').waitFor({ timeout: 5000 })
    })
  },
  {
    name: 'podcast-edit-episode-match',
    path: `/item/${ITEM_ID}`,
    actor: 'root',
    prepare: onItemPage(async (page) => {
      await editButton(page).click({ timeout: 5000 })
      await page.getByRole('dialog').waitFor({ timeout: 5000 })
      await page.getByRole('dialog').getByText('Match', { exact: true }).click({ timeout: 5000 })
    })
  },
  {
    name: 'podcast-remove-episode',
    path: `/item/${ITEM_ID}`,
    actor: 'root',
    prepare: onItemPage(async (page) => {
      await page.locator('button[aria-label="Remove Episode"]:visible').first().click({ timeout: 5000 })
      await page.getByRole('dialog').waitFor({ timeout: 5000 })
    })
  }
]
