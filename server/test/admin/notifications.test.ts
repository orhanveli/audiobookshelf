import { describe, expect, spyOn, test } from 'bun:test'
import { BASE, login, logs, makeApp, useTempDir } from '../auth/helpers'
import { recordingPorts } from '../helpers/recording-ports'

useTempDir()

async function adminApp() {
  const { ports } = recordingPorts()
  const { app, deps } = await makeApp({ ports })
  const { user } = (await (await login(app, 'admin')).json()) as { user: { accessToken: string } }
  const send = (method: string, path: string, body?: unknown) => app.request(`${BASE}/api${path}`, { method, headers: { authorization: `Bearer ${user.accessToken}`, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  const row = () => JSON.parse(deps.sqlite.query<{ value: string }, []>("SELECT value FROM settings WHERE key = 'notification-settings'").get()!.value)
  const fixtureId = row().notifications[0].id as string
  return { deps, ports, send, row, fixtureId }
}

describe('notifications', () => {
  test('create saves Notification.toJSON() as legacy writes it: undefined templates left out, type null, counters reset', async () => {
    const { send, row } = await adminApp()
    const before = Date.now()
    const res = await send('POST', '/notifications', { eventName: 'onTest', urls: ['http://127.0.0.1:1/n'], enabled: 1, extra: 'ignored' })
    const body = await res.json()
    const created = row().notifications[1]
    expect(body.notifications[1]).toEqual(created)
    expect(Object.keys(created)).toEqual(['id', 'libraryId', 'eventName', 'urls', 'enabled', 'type', 'lastFiredAt', 'lastAttemptFailed', 'numConsecutiveFailedAttempts', 'numTimesFired', 'createdAt'])
    expect(created).toMatchObject({ libraryId: null, eventName: 'onTest', urls: ['http://127.0.0.1:1/n'], enabled: true, type: null, lastFiredAt: null, numTimesFired: 0 })
    expect(created.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    expect(created.createdAt).toBeGreaterThanOrEqual(before)
  })

  test('update: enabling a disabled notification resets its failure state; urls compare by their joined text', async () => {
    const { deps, send, row, fixtureId } = await adminApp()
    const stored = row()
    Object.assign(stored.notifications[0], { enabled: false, lastFiredAt: 5, lastAttemptFailed: true, numConsecutiveFailedAttempts: 3 })
    await deps.settings.saveNotificationSettings(stored)
    await send('PATCH', `/notifications/${fixtureId}`, { id: fixtureId, enabled: true, urls: ['http://127.0.0.1:1/notify'] })
    expect(row().notifications[0]).toMatchObject({ enabled: true, lastFiredAt: null, lastAttemptFailed: false, numConsecutiveFailedAttempts: 0, urls: ['http://127.0.0.1:1/notify'] })
  })

  test('GET /notifications/test passes fail=1 to the port; GET /notifications/:id/test sends that notification once an Apprise URL is set', async () => {
    const { ports, send, fixtureId } = await adminApp()
    const fire = spyOn(ports.notifications, 'fireTestEvent').mockResolvedValue(undefined)
    expect((await send('GET', '/notifications/test?fail=1')).status).toBe(200)
    expect((await send('GET', '/notifications/test')).status).toBe(200)
    expect(fire.mock.calls).toEqual([[true], [false]])

    await send('PATCH', '/notifications', { appriseApiUrl: 'http://127.0.0.1:1/apprise' })
    const sendTest = spyOn(ports.notifications, 'sendTestNotification').mockResolvedValueOnce(true).mockResolvedValueOnce(false)
    expect((await send('GET', `/notifications/${fixtureId}/test`)).status).toBe(200)
    expect((await send('GET', `/notifications/${fixtureId}/test`)).status).toBe(500)
    expect(sendTest.mock.calls[0]![0]).toMatchObject({ id: fixtureId, eventName: 'onPodcastEpisodeDownloaded' })
  })

  test('legacy throws answered with 500, nothing saved: create with an event and no urls, update with urls that are not an array', async () => {
    const { send, row, fixtureId } = await adminApp()
    const before = row()
    expect((await send('POST', '/notifications', { eventName: 'onTest' })).status).toBe(500)
    expect((await send('POST', '/notifications', { eventName: 'onTest', urls: null })).status).toBe(500)
    expect((await send('PATCH', `/notifications/${fixtureId}`, { id: fixtureId, titleTemplate: 'changed', urls: 'x' })).status).toBe(500)
    expect(row()).toEqual(before)
    expect(logs.error.mock.calls.flat().join(' ')).not.toContain('Unhandled error')
  })
})
