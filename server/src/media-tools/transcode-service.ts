import { mkdir, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { logger } from '../lib/logger'
import type { OpenPlaybackSession, StreamHandle, TranscodePort } from '../ports'
import type { PortContext } from '../ports/context'
import { deviceDescription } from '../services/playback/devices'
import { Stream } from './stream'

// Legacy tests the same pattern unanchored.
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

/** `TranscodePort`: the open HLS streams (legacy `PlaybackSessionManager`'s stream half). */
export class TranscodeService implements TranscodePort {
  private readonly streams = new Map<string, Stream>()
  private stopped = false

  constructor(private readonly ctx: PortContext) {}

  private get streamsPath(): string {
    return join(this.ctx.config.metadataPath, 'streams')
  }

  async openStream(session: OpenPlaybackSession, startTime: number): Promise<StreamHandle> {
    const item = await this.ctx.libraryItems.getExpandedById(session.libraryItemId!)
    if (!item) throw new Error(`[PlaybackSessionManager] Library item "${session.libraryItemId}" not found`)
    if (this.stopped) throw new Error('[PlaybackSessionManager] Server is stopping')
    const stream = new Stream(this.ctx, session, item, this.streamsPath, startTime)
    this.streams.set(stream.id, stream)
    stream.onClosed = () => {
      logger.debug(`[PlaybackSessionManager] Stream closed for session "${session.id}" (Device: ${deviceDescription(session.deviceInfo)})`)
      session.stream = null
      this.streams.delete(stream.id)
    }
    try {
      await stream.generatePlaylist()
    } catch (error) {
      this.streams.delete(stream.id)
      await rm(join(this.streamsPath, stream.id), { recursive: true, force: true }).catch(() => {}) // the write error is the one to report
      throw error
    }
    void stream.start()
    return stream
  }

  getStream(id: string): StreamHandle | null {
    return this.streams.get(id) ?? null
  }

  async closeStream(id: string): Promise<void> {
    await this.streams.get(id)?.close()
  }

  /** Startup: deletes the folders of streams that were open when the server last ended. Rejects when the streams folder cannot be made (the server does not start, as in legacy). */
  async removeOrphanStreams(): Promise<void> {
    const { streamsPath } = this
    try {
      await mkdir(streamsPath, { recursive: true })
    } catch (error) {
      const message = `[PlaybackSessionManager] Failed to create streams directory at "${streamsPath}"`
      logger.error(`${message}: ${(error as Error).message}`)
      throw new Error(message, { cause: error })
    }
    try {
      const { sessions } = this.ctx.deps().areas.playback.playbackSessions
      for (const entry of await readdir(streamsPath, { withFileTypes: true })) {
        // `isDirectory()` is false for a symlink
        if (!entry.isDirectory() || !UUID_V4.test(entry.name) || sessions.some((s) => s.id === entry.name)) continue
        const streamPath = join(streamsPath, entry.name)
        logger.debug(`[PlaybackSessionManager] Removing orphan stream "${streamPath}"`)
        await rm(streamPath, { recursive: true, force: true })
      }
    } catch (error) {
      logger.error(`[PlaybackSessionManager] cleanOrphanStreams failed`, error)
    }
  }

  /** Shutdown: kills every transcode; nothing is emitted and the folders stay for `removeOrphanStreams`. */
  async stop(): Promise<void> {
    this.stopped = true
    await Promise.all([...this.streams.values()].map((stream) => stream.stop()))
    this.streams.clear()
  }
}
