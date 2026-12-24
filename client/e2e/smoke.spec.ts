import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, test, type Page } from '@playwright/test'
import { FIXTURE_USERS } from '../../contract/fixtures/users.ts'
import { openAs } from '../scripts/parity/login.ts'
import type { Actor } from '../scripts/parity/types.ts'

// Contract fixture ids (contract/fixtures/data/config/absdatabase.sqlite).
const BOOK_LIBRARY = '0d9693ea-6530-4308-81d2-031badf5d98f'
const BOOK_1 = '7ae8a326-77b4-473d-910c-7a76794365a2' // two mp3 tracks
const EBOOK_ONLY = '5bab53d8-f202-4a23-b4b8-c8c598d90075' // the fixture's epub
const BOOK_SOLO = '9275ed7d-aa96-41ba-a0dd-f71f665031c8'
const PODCAST_LIBRARY = '3959f9a2-d2a4-44d7-bb8c-c6de95a5f484'
const FIXTURE_MP3 = fileURLToPath(new URL('../../contract/fixtures/media/books/Author One/Series A/Book 1/01.mp3', import.meta.url))

const env = (name: string) =>
  process.env[name] ??
  (() => {
    throw new Error(`${name} is unset: run through playwright.config.ts (global-setup.ts)`)
  })()
const apiOrigin = env('E2E_API_ORIGIN')
const clientOrigin = env('E2E_CLIENT_ORIGIN')
const basePath = env('E2E_BASE_PATH')
const stubOrigin = env('E2E_STUB_ORIGIN')
/** The app's URL for a path below the base path. */
const app = (path: string) => `${clientOrigin}${basePath}${path}`
const open = (page: Page, actor: Actor, path: string) => openAs(page, clientOrigin, apiOrigin, basePath, actor, path)

async function login(actor: Exclude<Actor, 'anon'>): Promise<string> {
  const res = await fetch(`${apiOrigin}${basePath}/login`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-return-tokens': 'true' }, body: JSON.stringify(FIXTURE_USERS[actor]) })
  expect(res.ok).toBe(true)
  const { user } = (await res.json()) as { user: { accessToken: string } }
  return user.accessToken
}

test('login and logout; a deep link reload bounces through /login and comes back', async ({ page }) => {
  await page.goto(app('/login'))
  await page.locator('#login-username').fill(FIXTURE_USERS.user.username)
  await page.locator('#login-password').fill(FIXTURE_USERS.user.password)
  await page.getByRole('button', { name: 'Submit' }).click()
  await page.waitForURL((u) => !u.pathname.endsWith('/login'))
  expect(await page.evaluate(() => localStorage.getItem('token'))).toBeTruthy()

  // Hard reload on a deep link while logged in (Review Focus 2).
  const seen: string[] = []
  page.on('framenavigated', (f) => f === page.mainFrame() && seen.push(f.url()))
  const deepLink = `/item/${BOOK_1}`
  await page.goto(app(deepLink))
  await page.waitForURL(app(deepLink))
  await expect(page.getByRole('heading', { name: 'Book 1' }).first()).toBeVisible()
  expect(seen).toContain(app(`/login?redirect=${encodeURIComponent(deepLink)}`))

  await page.goto(app('/account'))
  await page.getByRole('button', { name: 'logout Logout', exact: true }).click()
  await page.waitForURL((u) => u.pathname.endsWith('/login'))
  expect(await page.evaluate(() => localStorage.getItem('token'))).toBeNull()
})

test('browse: home shelves, the book library bookshelf, an item', async ({ page }) => {
  await open(page, 'user', '/')
  await expect(page.getByText('Recently Added').first()).toBeVisible()
  await page.getByRole('link', { name: 'import_contacts Library', exact: true }).click()
  // By path: the bookshelf adds its sort query (`?sort=…&desc=0`) to the URL as it mounts, which can be before this wait starts.
  await page.waitForURL((u) => u.pathname === `${basePath}/library/${BOOK_LIBRARY}/bookshelf`)
  // The home shelves stay up for a moment after the URL changes: only the library bookshelf has #shelf-N rows.
  const card = page.locator('[id^="shelf-"] [id^="book-card-"]').filter({ hasText: 'Book Solo' })
  // Hovering shows the Play button over the card's centre, so a click there plays the book: click the title.
  await card.hover()
  await expect(card.getByTestId('playButton')).toBeVisible()
  await card.getByTestId('title').click()
  await page.waitForURL(/\/item\//)
  await expect(page.getByRole('heading', { name: 'Book Solo' }).first()).toBeVisible()
})

test('play with progress sync, add a bookmark, close the player', async ({ page }) => {
  // The fixture books last 4 to 6 seconds: the player's 25 s of listening run on Playwright's clock (the interval adds the
  // Date.now() time between its ticks), while the audio itself plays in real time.
  await page.clock.install()
  await open(page, 'user', `/item/${BOOK_1}`)
  const sync = page.waitForRequest((r) => /\/api\/session\/[^/]+\/sync$/.test(r.url()) && r.method() === 'POST')
  await page.locator('button.bg-success:visible', { hasText: 'Play' }).first().click()
  const player = page.locator('#mediaPlayerContainer')
  await expect(player.getByRole('button', { name: 'Pause' })).toBeVisible()
  await page.clock.runFor(25_000)
  const syncBody = (await sync).postDataJSON() as { timeListened: number }
  expect(syncBody.timeListened).toBeGreaterThanOrEqual(20)
  const token = await login('user')
  const progress = (await (await fetch(`${apiOrigin}${basePath}/api/me/progress/${BOOK_1}`, { headers: { authorization: `Bearer ${token}` } })).json()) as { currentTime: number }
  expect(progress.currentTime).toBeGreaterThan(0)
  // Paused, so the short track does not end (and the player move on) before the bookmark and the close.
  await player.getByRole('button', { name: 'Pause' }).click()

  await player.getByRole('button', { name: 'View bookmarks' }).click()
  const created = page.waitForResponse((r) => r.url().endsWith(`/api/me/item/${BOOK_1}/bookmark`) && r.request().method() === 'POST')
  await page.getByRole('dialog').getByPlaceholder('Note').fill('Smoke bookmark')
  await page.getByRole('dialog').locator('button[type="submit"]').click()
  expect((await created).ok()).toBe(true)
  // Legacy closes the modal once the bookmark is made.
  await expect(page.getByRole('dialog')).toBeHidden()

  const closed = page.waitForRequest((r) => /\/api\/session\/[^/]+\/close$/.test(r.url()) && r.method() === 'POST')
  await player.getByRole('button', { name: 'Close player' }).click()
  await closed
  await expect(player).toBeHidden()
})

test('settings: a server setting persists across a reload', async ({ page }) => {
  await open(page, 'root', '/config')
  const toggle = page.getByRole('switch', { name: 'Store covers with item' })
  const before = (await toggle.getAttribute('aria-checked')) === 'true'
  const saved = page.waitForResponse((r) => r.url().endsWith('/api/settings') && r.request().method() === 'PATCH')
  await toggle.click()
  expect((await saved).ok()).toBe(true)
  await page.reload()
  await expect(page.getByRole('switch', { name: 'Store covers with item' })).toHaveAttribute('aria-checked', String(!before))
})

test('OIDC callback: ?accessToken= logs in and leaves the address bar', async ({ page }) => {
  const token = await login('user')
  await page.goto(app(`/login?accessToken=${encodeURIComponent(token)}`))
  await page.waitForURL((u) => !u.pathname.endsWith('/login'))
  expect(await page.evaluate(() => location.search)).not.toContain('accessToken')
  expect(await page.evaluate(() => localStorage.getItem('token'))).toBe(token)
  await expect(page.getByText('Recently Added').first()).toBeVisible()
})

test('OIDC login: the whole way through the provider and back, then the provider logout', async ({ page }) => {
  const issuer = `${stubOrigin}/users-auth`
  const saved = await fetch(`${apiOrigin}${basePath}/api/auth-settings`, {
    method: 'PATCH',
    headers: { authorization: `Bearer ${await login('root')}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      authActiveAuthMethods: ['local', 'openid'],
      authOpenIDIssuerURL: issuer,
      authOpenIDAuthorizationURL: `${issuer}/authorize`,
      authOpenIDTokenURL: `${issuer}/token`,
      authOpenIDUserInfoURL: `${issuer}/userinfo`,
      authOpenIDJwksURL: `${issuer}/jwks`,
      authOpenIDLogoutURL: `${issuer}/logout`,
      authOpenIDClientID: 'contract-client',
      authOpenIDClientSecret: 'contract-secret',
      authOpenIDSubfolderForRedirectURLs: basePath,
      authOpenIDAutoRegister: true
    })
  })
  expect(saved.ok).toBe(true)

  // Every hop of the redirects, in order.
  const hops: string[] = []
  page.on('request', (r) => r.isNavigationRequest() && hops.push(r.url().split('?')[0]))
  await page.goto(app('/login'))
  await page.getByRole('link', { name: 'Login with OpenId' }).click()
  await expect(page.getByText('Recently Added').first()).toBeVisible()
  expect(hops).toEqual([app('/login'), app('/auth/openid'), `${issuer}/authorize`, app('/auth/openid/callback'), app('/login')])
  expect(page.url()).not.toContain('accessToken')

  // The provider's user, registered by this login.
  await page.goto(app('/account'))
  await expect(page.getByLabel('Username')).toHaveValue('oidcuser')
  await page.getByRole('button', { name: 'logout Logout', exact: true }).click()
  await page.waitForURL((u) => u.href.startsWith(`${issuer}/logout?`))
  await page.goto(app('/account'))
  await page.waitForURL((u) => u.pathname.endsWith('/login'))
})

test('language: switching to de changes the labels without a reload and survives one', async ({ page }) => {
  await open(page, 'user', '/account')
  await expect(page.getByText('Language', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'English' }).click()
  await page.getByRole('menuitem', { name: 'Deutsch' }).click()
  await expect(page.getByText('Sprache', { exact: true })).toBeVisible()
  expect(await page.evaluate(() => localStorage.getItem('lang'))).toBe('de')
  await page.reload()
  await expect(page.getByText('Sprache', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'logout Abmelden', exact: true })).toBeVisible()
})

test('upload: a fixture mp3 becomes a new item after the scan', async ({ page }) => {
  const headers = { authorization: `Bearer ${await login('root')}` }
  const itemTotal = async () => ((await (await fetch(`${apiOrigin}${basePath}/api/libraries/${BOOK_LIBRARY}/items?limit=1`, { headers })).json()) as { total: number }).total
  const before = await itemTotal()

  await open(page, 'root', '/upload')
  await page.getByTestId('upload-files').setInputFiles({ name: 'smoke-upload.mp3', mimeType: 'audio/mpeg', buffer: readFileSync(FIXTURE_MP3) })
  await page.getByLabel('Title', { exact: true }).fill('Smoke Upload')
  await page.getByLabel('Author', { exact: true }).fill('Smoke Author')
  const uploaded = page.waitForResponse((r) => r.url().endsWith('/api/upload') && r.request().method() === 'POST')
  await page.getByRole('button', { name: 'Upload', exact: true }).click()
  expect((await uploaded).ok()).toBe(true)

  // Legacy's file watcher does not see the new folder under the macOS temp dir, so the scan is started here as an admin
  // would. It answers before it scans, so the item total is polled; the card's title comes from the mp3's tags.
  const scan = await fetch(`${apiOrigin}${basePath}/api/libraries/${BOOK_LIBRARY}/scan`, { method: 'POST', headers })
  expect(scan.ok).toBe(true)
  // The scan runs ffprobe, whose first launch on a machine can take seconds.
  await expect.poll(itemTotal, { timeout: 30_000 }).toBe(before + 1)
  await page.goto(app(`/library/${BOOK_LIBRARY}/bookshelf`))
  await expect(page.locator('[id^="book-card-"]')).toHaveCount(before + 1)
})

test('edit metadata, then match from a provider result', async ({ page }) => {
  await open(page, 'root', `/item/${BOOK_SOLO}`)
  await page.locator('#item-page-wrapper button.icon-btn[aria-label="Edit"]').click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Title', { exact: true }).fill('Book Solo Edited')
  const saved = page.waitForResponse((r) => r.url().endsWith(`/api/items/${BOOK_SOLO}/media`) && r.request().method() === 'PATCH')
  await dialog.getByRole('button', { name: 'Save', exact: true }).click()
  expect((await saved).ok()).toBe(true)
  await expect(page.getByRole('heading', { name: 'Book Solo Edited' }).first()).toBeVisible()

  // A fixed provider answer: the client side of the custom-provider flow (the providers themselves are server contract cases).
  await page.route('**/api/search/books?*', (route) => route.fulfill({ json: [{ title: 'Book Solo Matched', author: 'Author Two', description: 'From the provider' }] }))
  await dialog.getByRole('tab', { name: 'Match' }).click()
  await dialog.getByRole('button', { name: 'Search', exact: true }).click()
  await dialog.getByText('Book Solo Matched').first().click()
  const matched = page.waitForResponse((r) => r.url().endsWith(`/api/items/${BOOK_SOLO}/media`) && r.request().method() === 'PATCH')
  await dialog.getByRole('button', { name: 'Submit', exact: true }).click()
  expect(((await matched).request().postDataJSON() as { metadata: { title: string } }).metadata.title).toBe('Book Solo Matched')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('heading', { name: 'Book Solo Matched' }).first()).toBeVisible()
})

// The Bun server gets the providers' recorded answers from e2e/no-network.ts; legacy's axios would need its own stand-in.
for (const { provider, label, isbn } of [
  { provider: 'storytel.tr', label: 'Storytel (TR)', isbn: '9786052231289' },
  { provider: 'dr', label: 'D&R (dr.com.tr)', isbn: '9789753638029' },
  { provider: 'kitapyurdu', label: 'Kitapyurdu', isbn: '9786257751520' }
]) {
  test(`match from ${label}: search, pick the first result, save`, async ({ page }) => {
    test.skip(process.env.E2E_SERVER === 'legacy', 'the provider answers are only stubbed in the Bun server')
    await open(page, 'root', `/item/${BOOK_SOLO}`)
    await page.locator('#item-page-wrapper button.icon-btn[aria-label="Edit"]').click()
    const dialog = page.getByRole('dialog')
    await dialog.getByRole('tab', { name: 'Match' }).click()
    await dialog.getByRole('button', { name: /^Provider/ }).click()
    await page.getByRole('menuitem', { name: label, exact: true }).click()
    // What the recordings were made with.
    await dialog.locator('#match-wrapper').getByLabel('Search Title').fill('Kürk Mantolu Madonna')
    await dialog.locator('#match-wrapper').getByLabel('Author', { exact: true }).fill('Sabahattin Ali')
    const searched = page.waitForResponse((r) => r.url().includes('/api/search/books?') && new URL(r.url()).searchParams.get('provider') === provider)
    await dialog.getByRole('button', { name: 'Search', exact: true }).click()
    expect((await searched).ok()).toBe(true)
    // In the tab: the dialog's own title is the item's, which is the same after the first match.
    await dialog.locator('#match-wrapper').getByRole('heading', { name: 'Kürk Mantolu Madonna' }).first().click()

    // The cover is a download from the provider's own host.
    await dialog.locator('form').filter({ hasText: 'Cover' }).getByRole('checkbox').first().click()
    const matched = page.waitForResponse((r) => r.url().endsWith(`/api/items/${BOOK_SOLO}/media`) && r.request().method() === 'PATCH')
    await dialog.getByRole('button', { name: 'Submit', exact: true }).click()
    expect((await matched).ok()).toBe(true)
    await page.keyboard.press('Escape')
    await expect(page.getByRole('heading', { name: 'Kürk Mantolu Madonna' }).first()).toBeVisible()
    const item = (await (await fetch(`${apiOrigin}${basePath}/api/items/${BOOK_SOLO}?expanded=1`, { headers: { authorization: `Bearer ${await login('root')}` } })).json()) as { media: { metadata: { title: string; authorName: string; isbn: string } } }
    expect(item.media.metadata).toMatchObject({ title: 'Kürk Mantolu Madonna', authorName: 'Sabahattin Ali', isbn })
  })
}

test('podcast: add from a feed, then queue an episode download from its feed', async ({ page }) => {
  const feedUrl = 'https://podcast.example/smoke.xml'
  const episode = {
    title: 'Smoke Episode 1',
    subtitle: '',
    description: '',
    descriptionPlain: '',
    pubDate: 'Mon, 01 Dec 2025 10:00:00 GMT',
    publishedAt: 1764583200000,
    guid: 'smoke-ep-1',
    episodeType: 'full',
    season: '',
    episode: '1',
    author: 'Smoke Host',
    duration: '00:01:00',
    durationSeconds: 60,
    explicit: '',
    enclosure: { url: 'https://podcast.example/ep1.mp3', type: 'audio/mpeg', length: '1000' }
  }
  const feed = { podcast: { metadata: { title: 'Smoke Podcast', author: 'Smoke Host', feedUrl, image: null, categories: [], description: 'A podcast', descriptionPlain: 'A podcast', type: 'episodic', language: 'en', explicit: 'false' }, episodes: [episode] } }
  // The server's feed fetch and episode download need the internet (Plan 3 and the owner check them).
  await page.route('**/api/podcasts/feed', (route) => route.fulfill({ json: feed }))
  await open(page, 'root', `/library/${PODCAST_LIBRARY}/podcast/search`)
  await page.getByPlaceholder(/RSS feed URL/i).fill(feedUrl)
  await page.getByRole('button', { name: 'Submit', exact: true }).first().click()
  const created = page.waitForResponse((r) => r.url().endsWith('/api/podcasts') && r.request().method() === 'POST')
  await page.getByRole('dialog').getByRole('button', { name: 'Submit', exact: true }).click()
  const createdRes = await created
  expect(createdRes.ok()).toBe(true)
  const itemId = ((await createdRes.json()) as { id: string }).id
  await page.waitForURL(app(`/item/${itemId}`))

  let downloadBody: unknown
  await page.route(`**/api/podcasts/${itemId}/download-episodes`, (route) => ((downloadBody = route.request().postDataJSON()), route.fulfill({ status: 200, body: 'OK' })))
  await page.getByRole('button', { name: 'Find Episodes' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByText('Smoke Episode 1').click()
  await dialog.getByRole('button', { name: /^Download/ }).click()
  await expect.poll(() => downloadBody).toEqual([expect.objectContaining({ title: 'Smoke Episode 1', enclosure: episode.enclosure })])
})

test('e-reader: turning a page saves an epubcfi location', async ({ page }) => {
  await open(page, 'user', `/item/${EBOOK_ONLY}`)
  await page.getByRole('button', { name: 'Read', exact: true }).first().click()
  const saved = page.waitForRequest((r) => r.url().endsWith(`/api/me/progress/${EBOOK_ONLY}`) && r.method() === 'PATCH' && String((r.postDataJSON() as { ebookLocation?: string }).ebookLocation).startsWith('epubcfi('))
  await page.locator('#reader iframe').first().waitFor()
  await page.keyboard.press('ArrowRight')
  expect(((await saved).postDataJSON() as { ebookLocation: string }).ebookLocation).toMatch(/^epubcfi\(/)
})

// Last: a restore replaces the database under every other flow.
test('backup: create, change an item, restore brings the item back', async ({ page }) => {
  const title = async () => {
    const res = await fetch(`${apiOrigin}${basePath}/api/items/${BOOK_1}`, { headers: { authorization: `Bearer ${await login('root')}` } })
    return ((await res.json()) as { media: { metadata: { title: string } } }).media.metadata.title
  }
  expect(await title()).toBe('Book 1')
  await open(page, 'root', '/config/backups')
  await page.getByRole('button', { name: 'Create Backup' }).click()
  const row = page.locator('#backups tr').filter({ has: page.getByRole('button', { name: 'Restore', exact: true }) })
  await expect(row).toHaveCount(1)

  const changed = await fetch(`${apiOrigin}${basePath}/api/items/${BOOK_1}/media`, {
    method: 'PATCH',
    headers: { authorization: `Bearer ${await login('root')}`, 'content-type': 'application/json' },
    body: JSON.stringify({ metadata: { title: 'After the backup' } })
  })
  expect(changed.ok).toBe(true)
  expect(await title()).toBe('After the backup')

  // The server refuses a restore while a task runs, such as the file watcher's batch for the upload flow's file (10 s).
  const runningTasks = async () => {
    const res = await fetch(`${apiOrigin}${basePath}/api/tasks`, { headers: { authorization: `Bearer ${await login('root')}` } })
    return ((await res.json()) as { tasks: { title: string; isFinished: boolean }[] }).tasks.filter((t) => !t.isFinished).map((t) => t.title)
  }
  await expect.poll(runningTasks, { timeout: 30_000, intervals: [1000] }).toEqual([])
  await row.getByRole('button', { name: 'Restore', exact: true }).click()
  const applied = page.waitForResponse((r) => /\/api\/backups\/[^/]+\/apply$/.test(r.url()))
  const left = page.waitForEvent('framenavigated')
  await page.getByRole('dialog').getByRole('button', { name: 'Restore', exact: true }).click()
  expect((await applied).ok()).toBe(true)
  // As in legacy, `backup_applied` (every client reloads) races with this tab's own way to `?backup=1`.
  await left
  await expect(page).toHaveURL((u) => u.pathname.endsWith('/config/backups') && ['', '?backup=1'].includes(u.search))
  await expect(row).toHaveCount(1)
  expect(await title()).toBe('Book 1')
  await page.goto(app(`/item/${BOOK_1}`))
  await expect(page.getByRole('heading', { name: 'Book 1' }).first()).toBeVisible()
})
