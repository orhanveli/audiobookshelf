import { describe, expect, test } from 'bun:test'
import { eq } from 'drizzle-orm'
import { devices, playbackSessions } from '../../src/db/schema'
import { playbackSessionFromRow, playbackSessionToJSONForClient, playbackSessionToOldJSON, type PlaybackSessionWithDevice } from '../../src/serializers/playback-session'
import { libraryItemToOldJSONExpanded } from '../../src/serializers/library-item'
import { makeApp, useTempDir } from '../auth/helpers'
import { asJson, fixtureItemIds, fixtureJson } from '../helpers/fixture-items'

useTempDir()

// Key lists copied from legacy objects/PlaybackSession.js toJSON / toJSONForClient and objects/DeviceInfo.js toJSON.
const KEYS = ['id', 'userId', 'libraryId', 'libraryItemId', 'bookId', 'episodeId', 'mediaType', 'mediaMetadata', 'chapters', 'displayTitle', 'displayAuthor', 'coverPath', 'duration', 'playMethod', 'mediaPlayer', 'deviceInfo', 'serverVersion', 'date', 'dayOfWeek', 'timeListening', 'startTime', 'currentTime', 'startedAt', 'updatedAt']
const CLIENT_KEYS = [...KEYS, 'audioTracks', 'libraryItem', 'coverAspectRatio']
const DEVICE_KEYS = ['id', 'userId', 'deviceId', 'ipAddress', 'browserName', 'browserVersion', 'osName', 'osVersion', 'deviceType', 'clientVersion', 'manufacturer', 'model', 'sdkVersion', 'clientName', 'deviceName']

/** The fixture's sessions with their device, as legacy's `include: device` loads them. */
async function sessionRows(deps: Awaited<ReturnType<typeof makeApp>>['deps']): Promise<PlaybackSessionWithDevice[]> {
  const rows = await deps.db.select().from(playbackSessions).leftJoin(devices, eq(playbackSessions.deviceId, devices.id))
  return rows.map((r) => ({ ...r.playbackSessions, device: r.devices }))
}

describe('playbackSessionToOldJSON (legacy PlaybackSession.getOldPlaybackSession(row).toJSON())', () => {
  test("values equal legacy's GET /api/me/listening-sessions for the fixture's closed sessions", async () => {
    const { deps } = await makeApp()
    const legacy = fixtureJson<{ sessions: Array<{ id: string }> }>('listening-sessions-user.json').sessions
    const rows = await sessionRows(deps)
    expect(legacy.length).toBe(rows.length)
    for (const row of rows) {
      const json = playbackSessionToOldJSON(row)
      expect(Object.keys(json)).toEqual(KEYS)
      expect(asJson(json)).toEqual(legacy.find((s) => s.id === row.id)!)
    }
  })

  test('device info keeps legacy key order; string fields that are null become "" (DeviceInfo stripAllTags)', async () => {
    const { deps } = await makeApp()
    const row = (await sessionRows(deps))[0]!
    const deviceInfo = playbackSessionToOldJSON({ ...row, device: { ...row.device!, deviceVersion: '1.2', clientName: 'Abs Android', extraData: { osName: 'Android', browserName: '<b>x</b>' } } }).deviceInfo!
    expect(Object.keys(deviceInfo)).toEqual(DEVICE_KEYS.filter((k) => k in deviceInfo))
    expect(deviceInfo).toMatchObject({ browserName: '<b>x</b>', osName: 'Android', sdkVersion: '1.2', manufacturer: '', model: '' })
    expect('browserVersion' in deviceInfo).toBe(false)
  })

  test('no device: deviceInfo {}; old ids dropped; defaults for empty fields; date from updatedAt when missing', async () => {
    const { deps } = await makeApp()
    const row = (await sessionRows(deps))[0]!
    const updatedAt = new Date(2024, 1, 3, 12, 0, 0) // local time, as legacy formats it
    const json = playbackSessionToOldJSON({
      ...row,
      device: null,
      libraryId: 'lib_old',
      extraData: { libraryItemId: 'li_old' },
      mediaItemType: 'podcastEpisode',
      mediaItemId: 'ep_old',
      displayTitle: null,
      displayAuthor: null,
      timeListening: 0,
      startTime: null,
      currentTime: null,
      mediaPlayer: '',
      date: null,
      dayOfWeek: null,
      updatedAt
    })
    expect(json).toMatchObject({ deviceInfo: {}, libraryId: null, libraryItemId: null, bookId: null, episodeId: null, mediaType: 'podcast', displayTitle: '', displayAuthor: '', timeListening: null, startTime: 0, currentTime: 0, mediaPlayer: null, chapters: [], date: '2024-02-03', dayOfWeek: 'Saturday', updatedAt: updatedAt.valueOf() })
  })

  test('mediaMetadata is a copy', async () => {
    const { deps } = await makeApp()
    const row = (await sessionRows(deps))[0]!
    const json = playbackSessionToOldJSON(row)
    expect(json.mediaMetadata).toEqual(row.mediaMetadata)
    expect(json.mediaMetadata).not.toBe(row.mediaMetadata)
  })
})

describe('playbackSessionToJSONForClient (legacy PlaybackSession.toJSONForClient)', () => {
  test('key order; libraryItem expanded or null; coverAspectRatio only when set', async () => {
    const { deps } = await makeApp()
    const session = playbackSessionFromRow((await sessionRows(deps))[0]!)
    const json = playbackSessionToJSONForClient(session)
    expect(Object.keys(json)).toEqual(CLIENT_KEYS)
    expect([json.audioTracks, json.libraryItem, 'coverAspectRatio' in asJson(json)]).toEqual([[], null, false])
    const item = (await deps.libraryItems.getExpandedById(fixtureItemIds().solo))!
    const track = { index: 1, startOffset: 0 }
    const full = playbackSessionToJSONForClient({ ...session, audioTracks: [track], coverAspectRatio: 1 }, item)
    expect([full.libraryItem, full.audioTracks, full.coverAspectRatio]).toEqual([libraryItemToOldJSONExpanded(item), [track], 1])
    expect(full.audioTracks[0]).not.toBe(track)
  })
})
