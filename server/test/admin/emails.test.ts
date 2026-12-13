import { describe, expect, spyOn, test } from 'bun:test'
import { BASE, login, logs, makeApp, useTempDir } from '../auth/helpers'
import { recordingPorts } from '../helpers/recording-ports'

useTempDir()

async function app(as: 'admin' | 'user' = 'admin') {
  const { ports, calls } = recordingPorts()
  const { app, deps } = await makeApp({ ports })
  const { user } = (await (await login(app, as)).json()) as { user: { accessToken: string } }
  const send = (method: string, path: string, body?: unknown) => app.request(`${BASE}/api${path}`, { method, headers: { authorization: `Bearer ${user.accessToken}`, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  const row = () => JSON.parse(deps.sqlite.query<{ value: string }, []>("SELECT value FROM settings WHERE key = 'email-settings'").get()!.value)
  const itemId = (title: string) => deps.sqlite.query<{ id: string }, [string]>('SELECT li.id FROM libraryItems li JOIN books b ON b.id = li.mediaId WHERE b.title = ?').get(title)!.id
  return { deps, ports, calls, send, row, itemId }
}

describe('emails', () => {
  test("PATCH /emails/settings saves legacy's cleaned values: port number, booleans, '' as null, devices fixed up", async () => {
    const { send, row } = await app()
    const res = await send('PATCH', '/emails/settings', { host: 'smtp.example.com', port: '587', secure: 0, pass: 'secret', testAddress: '', ereaderDevices: [{ name: 'K', email: 'k@example.com', availabilityOption: 'userOrUp', users: ['u1'] }, { name: 'S', email: 's@example.com', availabilityOption: 'specificUsers', users: [] }, 7] })
    const { settings } = await res.json()
    expect(row()).toEqual(settings)
    expect(settings).toMatchObject({ host: 'smtp.example.com', port: 587, secure: false, pass: 'secret', testAddress: null })
    expect(settings.ereaderDevices).toEqual([
      { name: 'K', email: 'k@example.com', availabilityOption: 'userOrUp', users: [] },
      { name: 'S', email: 's@example.com', availabilityOption: 'adminOrUp', users: [] }
    ])
    // The SMTP password is never logged.
    expect([...logs.error.mock.calls, ...logs.warn.mock.calls, ...logs.info.mock.calls].flat().join(' ')).not.toContain('secret')
  })

  test('POST /emails/ereader-devices tells admin sockets only when the list changed', async () => {
    const { send, calls } = await app()
    const kindle = { name: 'Kindle', email: 'kindle@example.com', availabilityOption: 'adminOrUp' }
    await send('POST', '/emails/ereader-devices', { ereaderDevices: [kindle] })
    expect(calls.filter((c) => c.method === 'adminEmitter')).toEqual([])
    const kobo = { name: 'Kobo', email: 'kobo@example.com', availabilityOption: 'guestOrUp' }
    expect(await (await send('POST', '/emails/ereader-devices', { ereaderDevices: [kindle, kobo] })).json()).toEqual({ ereaderDevices: [kindle, kobo] })
    expect(calls.filter((c) => c.method === 'adminEmitter')).toEqual([{ port: 'realtime', method: 'adminEmitter', args: ['ereader-devices-updated', { ereaderDevices: [kindle, kobo] }] }])
  })

  test("send-ebook-to-device hands the ebook path and the device to the email port; its failure is legacy's 400 text", async () => {
    const { ports, send, itemId, deps } = await app()
    const sendEBook = spyOn(ports.email, 'sendEBookToDevice').mockResolvedValueOnce({ ok: true, value: undefined }).mockResolvedValueOnce({ ok: false, status: 400, message: 'Failed to send ebook to device' })
    const body = { libraryItemId: itemId('Ebook Only'), deviceName: 'Kindle' }
    expect((await send('POST', '/emails/send-ebook-to-device', body)).status).toBe(200)
    const res = await send('POST', '/emails/send-ebook-to-device', body)
    expect([res.status, await res.text()]).toEqual([400, 'Failed to send ebook to device'])
    const ebookPath = JSON.parse(deps.sqlite.query<{ f: string }, []>("SELECT ebookFile AS f FROM books WHERE title = 'Ebook Only'").get()!.f).metadata.path
    expect(sendEBook.mock.calls[0]).toEqual([ebookPath, { name: 'Kindle', email: 'kindle@example.com', availabilityOption: 'adminOrUp' }])
  })

  test('POST /emails/test answers what the email port answers', async () => {
    const { ports, send } = await app()
    spyOn(ports.email, 'sendTest').mockResolvedValueOnce({ ok: true, value: undefined }).mockResolvedValueOnce({ ok: false, status: 400, message: 'Failed to verify SMTP connection' })
    expect((await send('POST', '/emails/test')).status).toBe(200)
    const res = await send('POST', '/emails/test')
    expect([res.status, await res.text()]).toEqual([400, 'Failed to verify SMTP connection'])
  })

  test('legacy throws answered with 500, nothing saved: a null device', async () => {
    const { send, row } = await app()
    const before = row()
    expect((await send('POST', '/emails/ereader-devices', { ereaderDevices: [null] })).status).toBe(500)
    expect((await send('PATCH', '/emails/settings', { host: 'changed', ereaderDevices: [{ name: 'a', email: 'b' }, null] })).status).toBe(500)
    expect(row()).toEqual(before)
    expect(logs.error.mock.calls.flat().join(' ')).not.toContain('Unhandled error')
  })
})
