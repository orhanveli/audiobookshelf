import { afterEach, describe, expect, spyOn, test } from 'bun:test'
import { eq } from 'drizzle-orm'
import { mediaItemShares, type MediaItemShareRow } from '../../src/db/schema'
import { LongTimeout } from '../../src/lib/long-timeout'
import type { OpenPlaybackSession } from '../../src/ports'
import { mediaItemShareJSONForClient, mediaItemShareToJSON, mediaItemShareToJSONForClient } from '../../src/serializers/media-item-share'
import { ShareRegistry } from '../../src/services/share-registry'
import { logs, makeApp, useTempDir } from '../auth/helpers'
import { recordingPorts } from '../helpers/recording-ports'

useTempDir()

const registries: ShareRegistry[] = []
afterEach(() => {
  while (registries.length) registries.pop()!.close()
})

async function setup() {
  const { deps } = await makeApp()
  const { ports, calls } = recordingPorts()
  const registry = new ShareRegistry({ db: deps.db, ports })
  registries.push(registry)
  const insert = async (slug: string, expiresAt: Date | null, mediaItemId = crypto.randomUUID()): Promise<MediaItemShareRow> => {
    const now = new Date()
    const row = { id: crypto.randomUUID(), mediaItemId, mediaItemType: 'book', slug, pash: 'pw', expiresAt, extraData: null, isDownloadable: false, createdAt: now, updatedAt: now, userId: null }
    await deps.db.insert(mediaItemShares).values(row)
    return row
  }
  const rowExists = async (id: string) => (await deps.db.select().from(mediaItemShares).where(eq(mediaItemShares.id, id))).length === 1
  const adminEmits = () => calls.filter((c) => c.port === 'realtime' && c.method === 'adminEmitter').map((c) => c.args as [string, Record<string, unknown>])
  return { deps, registry, calls, insert, rowExists, adminEmits }
}

const until = async (condition: () => Promise<boolean> | boolean) => {
  for (let i = 0; i < 100 && !(await condition()); i++) await Bun.sleep(10)
}

describe('ShareRegistry.init (legacy ShareManager.loadMediaItemShares)', () => {
  test('deletes an expired share, keeps the fixture share, and the expired slug is not findable', async () => {
    const { deps, registry, insert, rowExists } = await setup()
    const expired = await insert('expired-one', new Date(Date.now() - 60_000))
    await registry.init()
    expect(await rowExists(expired.id)).toBe(false)
    expect(registry.findBySlug('expired-one')).toBeNull()
    expect(registry.findByMediaItemId(expired.mediaItemId!)).toBeNull()
    const fixture = (await deps.db.select().from(mediaItemShares).where(eq(mediaItemShares.slug, 'fixture-share')))[0]!
    expect(registry.findBySlug('fixture-share')!.id).toBe(fixture.id)
    expect(registry.findByMediaItemId(fixture.mediaItemId!)!.slug).toBe('fixture-share')
  })

  test('a share that expires later is loaded and scheduled; the stored JSON is the row (toJSON)', async () => {
    const { registry, insert } = await setup()
    const live = await insert('live', new Date(Date.now() + 3_600_000))
    await registry.init()
    expect(registry.findBySlug('live')).toEqual(mediaItemShareJSONForClient(mediaItemShareToJSON(live)) as never)
  })

  test('findBy* answer a client-safe copy: no pash, userId or extraData, and changing it leaves the registry alone', async () => {
    const { registry, insert } = await setup()
    const share = await insert('safe', null)
    await registry.init()
    const found = registry.findBySlug('safe')! as Record<string, unknown>
    expect(Object.keys(found)).toEqual(['id', 'mediaItemId', 'mediaItemType', 'slug', 'expiresAt', 'isDownloadable', 'createdAt', 'updatedAt'])
    expect(JSON.stringify(found)).not.toContain('pw')
    found.slug = 'changed'
    found.playbackSession = {}
    expect(registry.findBySlug('safe')).not.toHaveProperty('playbackSession')
    expect(registry.findByMediaItemId(share.mediaItemId!)!.slug).toBe('safe')
    expect(registry.findBySlug('changed')).toBeNull()
  })
})

describe('expiry (legacy ShareManager.scheduleMediaItemShare)', () => {
  // 400 ms, not 50: on a loaded CI runner insert + init took longer than 50 ms, so init() saw the share as already expired.
  test('a share scheduled 400 ms ahead removes its row and emits share_closed to admins', async () => {
    const { registry, insert, rowExists, adminEmits } = await setup()
    const share = await insert('soon', new Date(Date.now() + 400))
    await registry.init()
    expect(registry.findBySlug('soon')).not.toBeNull()
    await until(async () => !(await rowExists(share.id)))
    expect(await rowExists(share.id)).toBe(false)
    expect(registry.findBySlug('soon')).toBeNull()
    expect(adminEmits()).toHaveLength(1)
    const [event, payload] = adminEmits()[0]!
    expect(event).toBe('share_closed')
    // toJSON() minus pash, userId and extraData: key order kept, Dates kept.
    expect(Object.keys(payload)).toEqual(['id', 'mediaItemId', 'mediaItemType', 'slug', 'expiresAt', 'isDownloadable', 'createdAt', 'updatedAt'])
    expect(payload).toEqual(mediaItemShareJSONForClient(mediaItemShareToJSON(share)) as never)
  })

  test('close() clears the pending timers: the share outlives its expiry', async () => {
    const { registry, insert, rowExists, adminEmits } = await setup()
    const share = await insert('closed-early', new Date(Date.now() + 400))
    await registry.init()
    expect(await rowExists(share.id)).toBe(true)
    registry.close()
    await Bun.sleep(500)
    expect(await rowExists(share.id)).toBe(true)
    expect(adminEmits()).toEqual([])
  })
})

describe('ShareRegistry.add (legacy ShareManager.openMediaItemShare)', () => {
  test('emits share_open to admins with toJSONForClient and makes the share findable', async () => {
    const { registry, insert, adminEmits } = await setup()
    const share = await insert('added', null)
    registry.add(share)
    expect(adminEmits()).toEqual([['share_open', mediaItemShareToJSONForClient(share) as never]])
    expect(registry.findBySlug('added')!.id).toBe(share.id)
    expect(registry.findByMediaItemId(share.mediaItemId!)!.id).toBe(share.id)
  })

  test('stores the creation-shaped object (legacy create().toJSON()): its share_closed payload has that key order, without pash/userId/extraData', async () => {
    const { registry, insert, adminEmits } = await setup()
    const share = await insert('created', null)
    registry.add(share)
    await registry.remove(share.id)
    const [event, payload] = adminEmits()[1]!
    expect(event).toBe('share_closed')
    expect(Object.keys(payload)).toEqual(['id', 'slug', 'expiresAt', 'mediaItemId', 'mediaItemType', 'isDownloadable', 'updatedAt', 'createdAt'])
  })

  test('a created share without isDownloadable has no such key (legacy: the request body omitted it)', async () => {
    const { registry, insert } = await setup()
    const share = await insert('created-no-dl', null)
    registry.add({ ...share, isDownloadable: undefined })
    expect(Object.keys(registry.findBySlug('created-no-dl')!)).toEqual(['id', 'slug', 'expiresAt', 'mediaItemId', 'mediaItemType', 'updatedAt', 'createdAt'])
  })

  test('a share whose isDownloadable is null keeps the key (null), unlike an unset one', async () => {
    const { registry, insert } = await setup()
    const share = await insert('created-null-dl', null)
    registry.add({ ...share, isDownloadable: null })
    expect(Object.keys(registry.findBySlug('created-null-dl')!)).toContain('isDownloadable')
  })

  test('a share with an expiry is scheduled', async () => {
    const { registry, insert, rowExists } = await setup()
    const share = await insert('added-soon', new Date(Date.now() + 50))
    registry.add(share)
    expect(registry.findBySlug('added-soon')).not.toBeNull()
    await until(async () => !(await rowExists(share.id)))
    expect(await rowExists(share.id)).toBe(false)
  })

  test('an already expired share is deleted and never findable (legacy warns and destroys)', async () => {
    const { registry, insert, rowExists } = await setup()
    const share = await insert('late', new Date(Date.now() - 1000))
    registry.add(share)
    expect(registry.findBySlug('late')).toBeNull()
    await until(async () => !(await rowExists(share.id)))
    expect(await rowExists(share.id)).toBe(false)
  })
})

describe('ShareRegistry.remove (legacy ShareManager.removeMediaItemShare)', () => {
  test('clears the timer, drops the share and its sessions, deletes the row, emits share_closed', async () => {
    const { registry, insert, rowExists, adminEmits } = await setup()
    const share = await insert('removed', new Date(Date.now() + 3_600_000))
    await registry.init()
    registry.openSharePlaybackSessions.push(session('s1', share.id), session('s2', 'other-share'))
    await registry.remove(share.id)
    expect(registry.findBySlug('removed')).toBeNull()
    expect(registry.openSharePlaybackSessions.map((s) => s.id)).toEqual(['s2'])
    expect(await rowExists(share.id)).toBe(false)
    expect(adminEmits().map(([event]) => event)).toEqual(['share_closed'])
  })

  test('an unknown share id does nothing', async () => {
    const { registry, adminEmits } = await setup()
    await registry.remove('nope')
    expect(adminEmits()).toEqual([])
  })
})

describe('ShareRegistry.reload (backup restore, P3-R20)', () => {
  const openShares = (registry: ShareRegistry) => (registry as unknown as { openShares: { mediaItemShare: { slug: string } }[] }).openShares.map((s) => s.mediaItemShare.slug).sort()

  test('reload holds each share once', async () => {
    const { registry, insert } = await setup()
    await insert('expiring', new Date(Date.now() + 3_600_000))
    logs.info.mockClear() // `makeApp` has a registry of its own
    await registry.init()
    await registry.reload()
    expect(openShares(registry)).toEqual(['expiring', 'fixture-share'])
    expect(logs.info.mock.calls.filter((c) => String(c[1]).includes('Loaded permanent media item share'))).toHaveLength(2)
  })

  test('reload clears the old expiry timers', async () => {
    const { registry, insert, rowExists, adminEmits } = await setup()
    const share = await insert('soon', new Date(Date.now() + 400))
    await registry.init()
    const clear = spyOn(LongTimeout.prototype, 'clear')
    try {
      await registry.reload()
      expect(clear).toHaveBeenCalledTimes(1)
    } finally {
      clear.mockRestore()
    }
    await until(async () => !(await rowExists(share.id)))
    await Bun.sleep(50)
    expect(adminEmits().map(([event]) => event)).toEqual(['share_closed'])
  })

  test('reload follows the DB', async () => {
    const { deps, registry, insert } = await setup()
    const gone = await insert('gone', null)
    await registry.init()
    await deps.db.delete(mediaItemShares).where(eq(mediaItemShares.id, gone.id))
    await insert('new', null)
    await registry.reload()
    expect(registry.findBySlug('gone')).toBeNull()
    expect(registry.findBySlug('new')).not.toBeNull()
  })

  test('reload keeps open share playback sessions', async () => {
    const { registry } = await setup()
    await registry.init()
    const open = { ...session('s', 'x'), shareSessionId: 'cookie' }
    registry.addOpenSharePlaybackSession(open)
    await registry.reload()
    expect(registry.findPlaybackSessionBySessionId('cookie')).toBe(open)
  })
})

describe('ShareRegistry.closeStaleOpenShareSessions (legacy ShareManager)', () => {
  test('closes open share sessions not updated in the last 24 hours', async () => {
    const { registry } = await setup()
    registry.openSharePlaybackSessions.push(session('fresh', 'x', Date.now() - 1000), session('stale', 'x', Date.now() - 25 * 3_600_000))
    registry.closeStaleOpenShareSessions()
    expect(registry.openSharePlaybackSessions.map((s) => s.id)).toEqual(['fresh'])
  })
})

describe('ShareRegistry share sessions (legacy add/close/findPlaybackSessionBySessionId)', () => {
  test('a session added is found by its share session id until it is closed; closing leaves the others', async () => {
    const { registry } = await setup()
    const a = { ...session('a', 'x'), shareSessionId: 'cookie-a' }
    const b = { ...session('b', 'x'), shareSessionId: 'cookie-b' }
    registry.addOpenSharePlaybackSession(a)
    registry.addOpenSharePlaybackSession(b)
    expect(registry.findPlaybackSessionBySessionId('cookie-a')).toBe(a)
    expect(registry.findPlaybackSessionBySessionId('a')).toBeUndefined() // by cookie, not by session id
    registry.closeSharePlaybackSession(a)
    expect(registry.findPlaybackSessionBySessionId('cookie-a')).toBeUndefined()
    expect(registry.openSharePlaybackSessions).toEqual([b])
  })
})

function session(id: string, mediaItemShareId: string, updatedAt = Date.now()): OpenPlaybackSession {
  return { id, mediaItemShareId, updatedAt, displayTitle: id } as OpenPlaybackSession
}
