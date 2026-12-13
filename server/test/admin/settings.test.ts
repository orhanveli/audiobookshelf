import { describe, expect, spyOn, test } from 'bun:test'
import { eq } from 'drizzle-orm'
import { settings } from '../../src/db/schema'
import { logger } from '../../src/lib/logger'
import { BASE, login, logs, makeApp, useTempDir } from '../auth/helpers'
import { recordingPorts } from '../helpers/recording-ports'

useTempDir()

async function adminApp() {
  const { ports, calls } = recordingPorts()
  const { app, deps } = await makeApp({ ports })
  const { user } = (await (await login(app, 'admin')).json()) as { user: { accessToken: string } }
  const patch = (body: unknown) => app.request(`${BASE}/api/settings`, { method: 'PATCH', headers: { authorization: `Bearer ${user.accessToken}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const cronCalls = () => calls.filter((c) => c.port === 'cron' && c.method === 'updateBackupCronSchedule').length
  return { deps, patch, cronCalls }
}

describe('PATCH /api/settings', () => {
  test('a changed backupSchedule updates the backup cron schedule once', async () => {
    const { deps, patch, cronCalls } = await adminApp()
    const res = await patch({ backupSchedule: '30 1 * * *' })
    expect(res.status).toBe(200)
    expect(deps.settings.serverSettings.backupSchedule).toBe('30 1 * * *')
    expect(cronCalls()).toBe(1)
  })

  test('no cron update when nothing changed or backupSchedule is absent', async () => {
    const { patch, cronCalls } = await adminApp()
    await patch({ backupSchedule: false }) // the fixture's value: no update made
    await patch({ language: 'de' })
    expect(cronCalls()).toBe(0)
  })

  test('legacy quirk: an unchanged backupSchedule sent with another change still updates the schedule', async () => {
    const { patch, cronCalls } = await adminApp()
    await patch({ backupSchedule: false, language: 'de' })
    expect(cronCalls()).toBe(1)
  })

  test('a logLevel change applies to the logger at once and is logged like Logger.setLogLevel', async () => {
    const { patch } = await adminApp()
    const debug = spyOn(console, 'debug').mockImplementation(() => {})
    try {
      await patch({ logLevel: 1 })
      expect(debug.mock.calls.map((args) => args[1])).toContain('Set Log Level to DEBUG')
      await patch({ logLevel: 3 })
      logs.info.mockClear()
      logger.info('probe')
      expect(logs.info).not.toHaveBeenCalled()
    } finally {
      debug.mockRestore()
    }
  })

  test('the response hides the secrets toJSONForBrowser drops and adds timeZone last', async () => {
    const { patch } = await adminApp()
    const { serverSettings } = (await (await patch({ language: 'de' })).json()) as { serverSettings: Record<string, unknown> }
    for (const key of ['tokenSecret', 'authOpenIDClientID', 'authOpenIDClientSecret', 'authOpenIDMobileRedirectURIs', 'authOpenIDGroupClaim', 'authOpenIDAdvancedPermsClaim']) {
      expect(serverSettings).not.toHaveProperty(key)
    }
    expect(Object.keys(serverSettings).at(-1)).toBe('timeZone')
    expect(serverSettings.language).toBe('de')
  })
})

describe('PATCH /api/settings persistence', () => {
  test('a change saves the whole row (toJSON, secrets included); no change saves nothing', async () => {
    const { deps, patch } = await adminApp()
    const save = spyOn(deps.settings, 'save')
    await patch({ language: 'en-us', tokenSecret: 'ignored' })
    expect(save).not.toHaveBeenCalled()
    await patch({ language: 'de' })
    expect(save).toHaveBeenCalledTimes(1)
    const [row] = await deps.db.select().from(settings).where(eq(settings.key, 'server-settings'))
    expect(JSON.stringify(row!.value)).toBe(JSON.stringify(deps.settings.serverSettings))
    expect((row!.value as Record<string, unknown>).language).toBe('de')
    expect((row!.value as Record<string, unknown>).tokenSecret).toBe(deps.settings.serverSettings.tokenSecret)
  })
})

// Legacy throws inside these async handlers and its unhandledRejection handler exits the process: here the request fails with
// the 500 page and nothing changes (porting/admin.md, P2-R26).
describe('legacy throws answered with 500', () => {
  async function admin() {
    const { app, deps } = await makeApp()
    const { user } = (await (await login(app, 'admin')).json()) as { user: { accessToken: string } }
    const send = (method: string, path: string, body?: unknown) => app.request(`${BASE}/api${path}`, { method, headers: { authorization: `Bearer ${user.accessToken}`, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
    return { deps, send }
  }

  test('sorting prefix entry that is an object with a trim key', async () => {
    const { deps, send } = await admin()
    const res = await send('PATCH', '/sorting-prefixes', { sortingPrefixes: ['the', { trim: 'x' }] })
    expect(res.status).toBe(500)
    expect(deps.settings.serverSettings.sortingPrefixes).toEqual(['the', 'a'])
  })

  test('tag param whose second decode fails', async () => {
    const { send } = await admin()
    expect((await send('DELETE', '/tags/%25')).status).toBe(500)
    expect((await send('DELETE', '/genres/%25')).status).toBe(500)
  })

  test('rename with an object, a two-element array or an empty array name', async () => {
    const { deps, send } = await admin()
    for (const body of [
      { tag: { a: 1 }, newTag: 'x' },
      { tag: 'adult', newTag: ['a', 'b'] },
      { tag: [], newTag: 'x' }
    ]) {
      expect((await send('POST', '/tags/rename', body)).status).toBe(500)
    }
    expect((await send('POST', '/genres/rename', { genre: 'Fiction', newGenre: { a: 1 } })).status).toBe(500)
    expect(await deps.areas.admin.tagsGenres.getAllTags()).toEqual(['adult'])
    expect(await deps.areas.admin.tagsGenres.getAllGenres()).toEqual(['Fiction', 'Mystery'])
  })
  test('GET /tags with a non-string tag among two or more (legacy sort calls toLowerCase on it)', async () => {
    const { deps, send } = await admin()
    // A number gets in through a rename to a number (contract case `tags: rename to a number`).
    deps.sqlite.run(`UPDATE books SET tags = '["adult", 5]' WHERE title = 'Book 1'`)
    expect((await send('GET', '/tags')).status).toBe(500)
    // Answered by the handler, not by a throw reaching app.onError.
    expect(logs.error.mock.calls.flat().join(' ')).not.toContain('Unhandled error')
    deps.sqlite.run(`UPDATE books SET tags = '[5]' WHERE title = 'Book 1'`)
    const one = await send('GET', '/tags')
    expect(one.status).toBe(200)
    expect(await one.json()).toEqual({ tags: [5] })
  })
})
