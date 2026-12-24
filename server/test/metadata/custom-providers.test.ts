import { describe, expect, test } from 'bun:test'
import { eq } from 'drizzle-orm'
import { customMetadataProviders, libraries } from '../../src/db/schema'
import { BASE, login, logPrefix, logs, makeApp, post, useTempDir } from '../auth/helpers'
import { recordingPorts } from '../helpers/recording-ports'

useTempDir()

const PROVIDERS = '/api/custom-metadata-providers'
const valid = { name: 'New provider', url: 'https://provider.example.test/abs', mediaType: 'book', authHeaderValue: 'Bearer test-only' }

async function setup() {
  const { ports, calls } = recordingPorts()
  const made = await makeApp({ ports })
  const admin = ((await (await login(made.app, 'admin')).json()) as { user: { accessToken: string } }).user.accessToken
  const auth = { authorization: `Bearer ${admin}` }
  const del = (id: string) => made.app.request(`${BASE}${PROVIDERS}/${id}`, { method: 'DELETE', headers: auth })
  const emits = () => calls.filter((c) => c.port === 'realtime').map((c) => ({ method: c.method, args: c.args }))
  return { ...made, auth, emits, del, create: (body: unknown) => post(made.app, PROVIDERS, body, auth) }
}

describe('custom metadata providers (legacy CustomMetadataProviderController)', () => {
  test('create emits custom_metadata_provider_added to everyone with the client JSON', async () => {
    const { create, emits } = await setup()
    const res = await create(valid)
    expect(res.status).toBe(200)
    const { provider } = (await res.json()) as { provider: { id: string } }
    expect(emits()).toEqual([{ method: 'emitter', args: ['custom_metadata_provider_added', { id: provider.id, name: 'New provider', mediaType: 'book', slug: `custom-${provider.id}` }] }])
  })

  test('delete emits custom_metadata_provider_removed to everyone, then answers 200 OK', async () => {
    const { deps, create, del, emits } = await setup()
    const { provider } = (await (await create({ ...valid, mediaType: 'podcast' })).json()) as { provider: { id: string } }
    const res = await del(provider.id)
    expect([res.status, await res.text()]).toEqual([200, 'OK'])
    expect(emits()[1]).toEqual({ method: 'emitter', args: ['custom_metadata_provider_removed', { id: provider.id, name: 'New provider', mediaType: 'podcast', slug: `custom-${provider.id}` }] })
    expect(await deps.db.select().from(customMetadataProviders).where(eq(customMetadataProviders.id, provider.id))).toEqual([])
  })

  test('delete moves libraries using the provider to google (book) or itunes (podcast), stamping updatedAt', async () => {
    const { deps, create, del } = await setup()
    const [books, podcasts] = await deps.db.select().from(libraries)
    const ids: string[] = []
    for (const mediaType of ['book', 'podcast']) ids.push(((await (await create({ ...valid, mediaType })).json()) as { provider: { id: string } }).provider.id)
    const before = new Date('2020-01-01T00:00:00.000Z')
    await deps.db
      .update(libraries)
      .set({ provider: `custom-${ids[0]}`, updatedAt: before })
      .where(eq(libraries.id, books!.id))
    await deps.db
      .update(libraries)
      .set({ provider: `custom-${ids[1]}`, updatedAt: before })
      .where(eq(libraries.id, podcasts!.id))

    expect((await del(ids[0]!)).status).toBe(200)
    expect((await del(ids[1]!)).status).toBe(200)
    const after = await deps.db.select().from(libraries)
    expect(after.map((l) => l.provider)).toEqual(['google', 'itunes'])
    for (const l of after) expect(l.updatedAt.getTime()).toBeGreaterThan(before.getTime())
  })

  test('an object or array field is refused with 400 (legacy: Sequelize throws and the process exits)', async () => {
    const { deps, create, emits } = await setup()
    const rows = async () => (await deps.db.select().from(customMetadataProviders)).length
    const count = await rows()
    for (const body of [
      { ...valid, name: { a: 1 } },
      { ...valid, mediaType: ['book'] },
      { ...valid, authHeaderValue: {} }
    ]) {
      const res = await create(body)
      expect([res.status, await res.text()]).toEqual([400, 'Invalid request body'])
    }
    expect(await rows()).toBe(count)
    expect(emits()).toEqual([])
  })

  test('a bad url logs legacy validateUrl and controller errors', async () => {
    const { create } = await setup()
    expect((await create({ ...valid, url: 'not a url' })).status).toBe(400)
    expect(logs.error.mock.calls.map((c) => c[1])).toEqual(['Invalid URL "not a url"', '[CustomMetadataProviderController] Invalid url "not a url"'])
    expect(logs.error.mock.calls[0]![0]).toEqual(logPrefix('ERROR'))
  })

  test('a non-admin is refused with legacy warning naming the path below /api', async () => {
    const { app } = await setup()
    const user = ((await (await login(app, 'user')).json()) as { user: { accessToken: string } }).user.accessToken
    const res = await app.request(`${BASE}${PROVIDERS}/nope`, { method: 'DELETE', headers: { authorization: `Bearer ${user}` } })
    expect(res.status).toBe(403)
    expect(logs.warn.mock.calls.map((c) => c[1])).toEqual(['[CustomMetadataProviderController] Non-admin user "user" attempted access route "/custom-metadata-providers/nope"'])
  })

  test('/search/providers merges custom book providers into books and booksCovers, podcast ones into podcasts', async () => {
    const { app, auth, create } = await setup()
    const podcast = ((await (await create({ ...valid, name: 'Pod', mediaType: 'podcast' })).json()) as { provider: { id: string } }).provider.id
    const { providers } = (await (await app.request(`${BASE}/api/search/providers`, { headers: auth })).json()) as Record<string, Record<string, { value: string; text: string }[]>>
    const fixture = providers!.books!.at(-1)!
    expect(fixture).toEqual({ value: expect.stringMatching(/^custom-/), text: 'stub' })
    expect(providers!.books!.some((p) => p.value === 'audiobookcovers')).toBe(false)
    expect(providers!.booksCovers!.slice(0, 2)).toEqual([
      { value: 'best', text: 'Best' },
      { value: 'google', text: 'Google Books' }
    ])
    expect(providers!.booksCovers!.slice(-2)).toEqual([fixture, { value: 'all', text: 'All' }])
    expect(providers!.podcasts).toEqual([
      { value: 'itunes', text: 'iTunes' },
      { value: `custom-${podcast}`, text: 'Pod' }
    ])
  })
})
