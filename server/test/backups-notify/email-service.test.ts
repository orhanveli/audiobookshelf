import { afterEach, expect, spyOn, test } from 'bun:test'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { EmailService, transportOptions } from '../../src/backups-notify/email-service'
import type { EmailSettings, EreaderDevice } from '../../src/db/json-types'
import type { PortContext } from '../../src/ports/context'
import { defaultEmailSettings } from '../../src/services/settings'
import { logPrefix, logs, makeApp, useTempDir } from '../auth/helpers'
import { startFakeSmtp } from '../helpers/fake-smtp'

useTempDir()

const servers: Array<{ stop(): Promise<void> }> = []
afterEach(async () => {
  while (servers.length) await servers.pop()!.stop()
})

async function smtp(opts?: { failData?: boolean }) {
  const server = await startFakeSmtp(opts)
  servers.push(server)
  return server
}

async function setup(stored: Partial<EmailSettings>) {
  const { deps } = await makeApp()
  await deps.settings.saveEmailSettings({ ...defaultEmailSettings(), host: '127.0.0.1', fromAddress: 'abs@example.com', ...stored })
  const ctx = { ...deps, ports: () => deps.ports, deps: () => deps } as unknown as PortContext
  return { deps, service: new EmailService(ctx) }
}

const settings = (over: Partial<EmailSettings> = {}): EmailSettings => ({ ...defaultEmailSettings(), host: 'smtp.example.com', ...over })
const device: EreaderDevice = { name: 'Kindle', email: 'kindle@example.com', availabilityOption: 'adminOrUp' }
const VERIFY_FAILED = { ok: false, status: 400, message: 'Failed to verify SMTP connection configuration' } as const

test('transportOptions: secure only on port 465, port left out when 0 or null', () => {
  expect(JSON.stringify(transportOptions(settings()))).toBe('{"host":"smtp.example.com","secure":true,"port":465}')
  expect(transportOptions(settings({ secure: false }))).toEqual({ host: 'smtp.example.com', secure: false, port: 465 })
  expect(transportOptions(settings({ port: 587 }))).toEqual({ host: 'smtp.example.com', secure: false, port: 587 })
  for (const port of [0, null as unknown as number]) expect(Object.keys(transportOptions(settings({ port })))).toEqual(['host', 'secure'])
})

test('transportOptions: auth when a user is set (a null pass is kept, a missing one is not), tls only for self-signed certs', () => {
  expect(JSON.stringify(transportOptions(settings({ user: 'u', pass: null, rejectUnauthorized: false })))).toBe(
    '{"host":"smtp.example.com","secure":true,"port":465,"auth":{"user":"u","pass":null},"tls":{"rejectUnauthorized":false}}'
  )
  expect(transportOptions(settings({ user: 'u', pass: undefined as unknown as null }))).not.toHaveProperty('auth')
  expect(transportOptions(settings({ user: '', pass: 'p' }))).not.toHaveProperty('auth')
})

test('sendTest sends to testAddress, else fromAddress', async () => {
  const server = await smtp()
  const { deps, service } = await setup({ port: server.port, user: 'u', pass: 'p', testAddress: 'test@example.com' })
  expect(await service.sendTest()).toEqual({ ok: true, value: undefined })
  await deps.settings.saveEmailSettings({ ...(await deps.settings.getEmailSettings()), testAddress: null })
  expect(await service.sendTest()).toEqual({ ok: true, value: undefined })

  expect(server.messages.map(({ from, to }) => ({ from, to }))).toEqual([
    { from: 'abs@example.com', to: ['test@example.com'] },
    { from: 'abs@example.com', to: ['abs@example.com'] }
  ])
  // Each mail logs in twice: once for the connection check, once for the send.
  expect(server.logins).toEqual(Array(4).fill({ user: 'u', pass: 'p' }))
  expect(server.messages[0]!.data).toContain('\r\nSubject: Test email from Audiobookshelf\r\n')
  expect(server.messages[0]!.data.split('\r\n\r\n')[1]!.trim()).toBe('Success!')
  expect(logs.info).toHaveBeenCalledWith(logPrefix('INFO'), '[EmailManager] Sending test email')
  expect(logs.info).toHaveBeenCalledWith(logPrefix('INFO'), '[EmailManager] Test email sent successfully', expect.objectContaining({ accepted: ['test@example.com'] }))
})

test('verify fails: 400 with the legacy text, for the test mail and an ebook', async () => {
  const server = await startFakeSmtp()
  await server.stop()
  const { service } = await setup({ port: server.port })
  expect(await service.sendTest()).toEqual(VERIFY_FAILED)
  expect(await service.sendEBookToDevice('/books/a.epub', device)).toEqual(VERIFY_FAILED)
  expect(logs.error).toHaveBeenCalledTimes(2)
  expect(logs.error).toHaveBeenCalledWith(logPrefix('ERROR'), '[EmailManager] Failed to verify SMTP connection config', expect.any(Error))
})

test('send fails: 400 with the error message', async () => {
  const server = await smtp({ failData: true })
  const { deps, service } = await setup({ port: server.port })
  const failed = { ok: false, status: 400, message: 'Message failed: 554 Transaction failed' } as const
  expect(await service.sendTest()).toEqual(failed)
  expect(logs.error).toHaveBeenCalledWith(logPrefix('ERROR'), '[EmailManager] Failed to send test email', expect.any(Error))

  const file = join(deps.config.configPath, 'a.epub')
  await writeFile(file, 'x')
  expect(await service.sendEBookToDevice(file, device)).toEqual(failed)
  expect(logs.error).toHaveBeenCalledWith(logPrefix('ERROR'), '[EmailManager] Failed to send ebook to device', expect.any(Error))
})

test('sendEBookToDevice attaches the file by path', async () => {
  const server = await smtp()
  const { deps, service } = await setup({ port: server.port })
  const bytes = Buffer.from(Array.from({ length: 5000 }, (_, i) => i % 256))
  const file = join(deps.config.configPath, "it's #1.epub")
  await writeFile(file, bytes)
  expect(await service.sendEBookToDevice(file, device)).toEqual({ ok: true, value: undefined })

  const { from, to, data } = server.messages[0]!
  expect({ from, to }).toEqual({ from: 'abs@example.com', to: ['kindle@example.com'] })
  expect(data).toContain('\r\nSubject: Here is your Ebook!\r\n')
  expect(data).toContain('<div dir="auto"></div>')
  const attachment = data.split(/\r\n--[^\r\n]+\r\n/).find((part) => /^Content-Disposition: attachment/m.test(part))!
  expect(attachment).toContain(`filename="it's #1.epub"`)
  expect(Buffer.from(attachment.split('\r\n\r\n')[1]!.split('\r\n--')[0]!, 'base64').equals(bytes)).toBe(true)
  expect(logs.info).toHaveBeenCalledWith(logPrefix('INFO'), `[EmailManager] Sending ebook "it's #1.epub" to device "Kindle"/"kindle@example.com"`)
  expect(logs.info).toHaveBeenCalledWith(logPrefix('INFO'), '[EmailManager] Ebook sent to device successfully', expect.objectContaining({ accepted: ['kindle@example.com'] }))
})

test('the addresses are read after the connection check, as legacy reads its live settings', async () => {
  const server = await smtp()
  const { deps, service } = await setup({ port: server.port, testAddress: 'new@example.com' })
  const old = { ...(await deps.settings.getEmailSettings()), testAddress: 'old@example.com' }
  spyOn(deps.settings, 'getEmailSettings').mockResolvedValueOnce(old)
  expect((await service.sendTest()).ok).toBe(true)
  expect(server.messages[0]!.to).toEqual(['new@example.com'])
})
