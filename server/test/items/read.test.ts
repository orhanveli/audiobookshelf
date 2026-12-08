import { describe, expect, test } from 'bun:test'
import type { EpisodeDownloadJSON, Plan3Ports } from '../../src/ports'
import { BASE, makeApp, post, useTempDir } from '../auth/helpers'
import { fixtureItemIds, fixtureJson } from '../helpers/fixture-items'
import { recordingPorts } from '../helpers/recording-ports'

useTempDir()

const PASSWORDS = { root: 'contract-root-pw', admin: 'contract-admin-pw', user: 'contract-user-pw', tagged: 'contract-tagged-pw' } as const
type Who = keyof typeof PASSWORDS

/** The app on the fixture DB, with a `get`/`batch` that sign in as a fixture user first. */
async function setup(ports?: Plan3Ports) {
  const { app } = await makeApp({ ports })
  const tokens = new Map<Who, string>()
  const token = async (who: Who) => {
    if (!tokens.has(who)) tokens.set(who, (await (await post(app, '/login', { username: who, password: PASSWORDS[who] })).json()).user.accessToken)
    return tokens.get(who)!
  }
  const get = async (who: Who, path: string) => app.request(`${BASE}/api${path}`, { headers: { authorization: `Bearer ${await token(who)}` } })
  const batch = async (who: Who, body?: unknown) => post(app, '/api/items/batch/get', body, { authorization: `Bearer ${await token(who)}` })
  return { get, batch, ids: fixtureItemIds() }
}

const download = (libraryItemId: string): EpisodeDownloadJSON => ({
  id: 'dl-1', episodeDisplayTitle: 'Episode Three', url: 'http://example.invalid/3.mp3', libraryItemId, libraryId: null, isFinished: false, failed: false,
  appendRandomId: false, startedAt: null, createdAt: 1, finishedAt: null, podcastTitle: null, podcastExplicit: false, season: null, episode: null,
  episodeType: 'full', publishedAt: null, guid: null
})

describe('GET /items/:id (legacy LibraryItemController.findOne)', () => {
  test('plain JSON unless expanded == 1 (loose equality, as legacy compares it)', async () => {
    const { get, ids } = await setup()
    const plain = fixtureJson('item-book-1.plain.json')
    const expanded = fixtureJson('item-book-1.json')
    expect(await (await get('user', `/items/${ids.book1}`)).json()).toEqual(plain)
    expect(await (await get('user', `/items/${ids.book1}?expanded=true&include=progress`)).json()).toEqual(plain)
    expect(await (await get('user', `/items/${ids.book1}?expanded=01`)).json()).toEqual(expanded)
    expect(await (await get('user', `/items/${ids.book1}?expanded[]=1`)).json()).toEqual(expanded)
  })

  test('progress: the user\'s row for the item, narrowed to `episode` when given', async () => {
    const { get, ids } = await setup()
    const podcast = fixtureJson('item-podcast.json')
    const [one, two] = podcast.media.episodes.map((e: { id: string }) => e.id)
    const progress = async (q: string) => (await (await get('user', `/items/${ids.podcast}?expanded=1&include=progress${q}`)).json()).userMediaProgress
    expect((await progress('')).episodeId).toBe(one)
    expect((await progress(`&episode=${one}`)).episodeId).toBe(one)
    expect(await progress(`&episode=${two}`)).toBeNull()
    expect((await (await get('root', `/items/${ids.podcast}?expanded=1&include=progress`)).json()).userMediaProgress).toBeNull()
  })

  test('rssfeed: the minified feed, or null', async () => {
    const { get, ids } = await setup()
    const book1 = await (await get('user', `/items/${ids.book1}?expanded=1&include=rssfeed`)).json()
    expect(book1.rssFeed).toMatchObject({ entityType: 'libraryItem', entityId: ids.book1 })
    expect((await (await get('user', `/items/${ids.ebook}?expanded=1&include=rssfeed`)).json()).rssFeed).toBeNull()
  })

  test('share: admins only, the client-safe copy', async () => {
    const { get, ids } = await setup()
    const asAdmin = await (await get('admin', `/items/${ids.book1}?expanded=1&include=share`)).json()
    expect(asAdmin.mediaItemShare).toMatchObject({ slug: 'fixture-share' })
    expect(Object.keys(asAdmin.mediaItemShare)).not.toContainAnyValues(['pash', 'userId', 'extraData'])
    expect('mediaItemShare' in (await (await get('user', `/items/${ids.book1}?expanded=1&include=share`)).json())).toBe(false)
    expect((await (await get('admin', `/items/${ids.ebook}?expanded=1&include=share`)).json()).mediaItemShare).toBeNull()
  })

  test('downloads: the queue, and the current download only when it is this item\'s', async () => {
    const { ports } = recordingPorts()
    const ids = fixtureItemIds()
    let current: EpisodeDownloadJSON | null = download(ids.podcast)
    ports.podcastDownloads.getEpisodeDownloadsInQueue = (id) => [download(id)]
    ports.podcastDownloads.currentDownload = () => current
    const { get } = await setup(ports)
    const path = `/items/${ids.podcast}?expanded=1&include=downloads`
    const mine = await (await get('root', path)).json()
    expect(mine.episodeDownloadsQueued).toEqual([download(ids.podcast)])
    expect(mine.episodesDownloading).toEqual([download(ids.podcast)])
    current = download('another-item')
    expect('episodesDownloading' in (await (await get('root', path)).json())).toBe(false)
    expect('episodeDownloadsQueued' in (await (await get('root', `/items/${ids.book1}?expanded=1&include=downloads`)).json())).toBe(false)
  })

  test('an array `include` answers the 500 page (legacy never answers)', async () => {
    const { get, ids } = await setup()
    const res = await get('user', `/items/${ids.book1}?include=a&include=b`)
    expect(res.status).toBe(500)
    expect(await res.text()).toContain('Internal Server Error')
  })
})

describe('POST /items/batch/get (legacy LibraryItemController.batchGet)', () => {
  test('every accessible item, expanded', async () => {
    const { batch, ids } = await setup()
    const res = await (await batch('user', { libraryItemIds: [ids.ebook, ids.podcast] })).json()
    expect(res.libraryItems.map((i: { id: string }) => i.id).sort()).toEqual([ids.ebook, ids.podcast].sort())
    expect(res.libraryItems.find((i: { id: string }) => i.id === ids.ebook)).toEqual(fixtureJson('item-ebook-only.json'))
  })

  test('a string is one id', async () => {
    const { batch, ids } = await setup()
    expect((await (await batch('user', { libraryItemIds: ids.ebook })).json()).libraryItems.map((i: { id: string }) => i.id)).toEqual([ids.ebook])
  })

  test('no ids: 403 "Invalid payload"; one hidden item: 403 "Forbidden"', async () => {
    const { batch, ids } = await setup()
    for (const body of [{ libraryItemIds: [] }, {}, undefined, { libraryItemIds: 5 }]) {
      const res = await batch('user', body)
      expect([res.status, await res.text()]).toEqual([403, 'Invalid payload'])
    }
    const res = await batch('tagged', { libraryItemIds: [ids.ebook, ids.book1] })
    expect([res.status, await res.text()]).toEqual([403, 'Forbidden'])
  })
})
