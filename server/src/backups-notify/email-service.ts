import path from 'node:path'
import { createTransport } from 'nodemailer'
import type { EmailSettings, EreaderDevice } from '../db/json-types'
import { logger } from '../lib/logger'
import type { EmailPort, PortResult } from '../ports'
import type { PortContext } from '../ports/context'

type TransportOptions = { host: string | null; secure: boolean; port?: number; auth?: { user: string; pass: string | null }; tls?: { rejectUnauthorized: false } }
type Mail = { to: string | undefined; subject: string; text?: string; html?: string; attachments?: Array<{ filename: string; path: string }> }

/** `EmailSettings.getTransportObject()` (`EmailSettings.js:114-138`), keys in that order. The result holds the SMTP password: never log it. */
export function transportOptions(s: EmailSettings): TransportOptions {
  return {
    host: s.host,
    // Only set to true for port 465 (https://nodemailer.com/smtp/#tls-options)
    secure: s.port === 465 && s.secure,
    ...(s.port ? { port: s.port } : {}),
    // An older row can lack `pass`; a null one is passed on.
    ...(s.user && s.pass !== undefined ? { auth: { user: s.user, pass: s.pass } } : {}),
    // Allow self-signed certs (https://nodemailer.com/smtp/#3-allow-self-signed-certificates)
    ...(s.rejectUnauthorized ? {} : { tls: { rejectUnauthorized: false } })
  }
}

/** Legacy `EmailManager` (`managers/EmailManager.js`): a new transporter per mail, from the current settings. */
export class EmailService implements EmailPort {
  constructor(private readonly ctx: PortContext) {}

  sendTest(): Promise<PortResult> {
    logger.info(`[EmailManager] Sending test email`)
    return this.send((s) => ({ to: s.testAddress || s.fromAddress || undefined, subject: 'Test email from Audiobookshelf', text: 'Success!' }), 'Test email sent successfully', 'Failed to send test email')
  }

  sendEBookToDevice(ebookPath: string, device: EreaderDevice): Promise<PortResult> {
    const filename = path.basename(ebookPath)
    logger.info(`[EmailManager] Sending ebook "${filename}" to device "${device.name}"/"${device.email}"`)
    return this.send(
      () => ({ to: device.email, subject: 'Here is your Ebook!', html: '<div dir="auto"></div>', attachments: [{ filename, path: ebookPath }] }),
      'Ebook sent to device successfully',
      'Failed to send ebook to device'
    )
  }

  private async send(mail: (s: EmailSettings) => Mail, sent: string, failed: string): Promise<PortResult> {
    const transporter = createTransport(transportOptions(await this.ctx.settings.getEmailSettings()))
    try {
      await transporter.verify()
    } catch (error) {
      logger.error(`[EmailManager] Failed to verify SMTP connection config`, error)
      return { ok: false, status: 400, message: 'Failed to verify SMTP connection configuration' }
    }
    // Read again: legacy takes the addresses from its live settings after the check.
    const settings = await this.ctx.settings.getEmailSettings()
    try {
      const result = await transporter.sendMail({ from: settings.fromAddress ?? undefined, ...mail(settings) })
      logger.info(`[EmailManager] ${sent}`, result)
      return { ok: true, value: undefined }
    } catch (error) {
      logger.error(`[EmailManager] ${failed}`, error)
      return { ok: false, status: 400, message: (error as Error).message || failed }
    }
  }
}
