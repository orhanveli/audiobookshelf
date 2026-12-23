// Legacy objects/Stream.js: the HLS transcode of one open playback session.
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import { logger } from '../lib/logger'
import type { OpenPlaybackSession, StreamHandle } from '../ports'
import type { PortContext } from '../ports/context'
import { libraryItemToOldJSONExpanded } from '../serializers/library-item'
import { podcastEpisodeToOldJSONExpanded } from '../serializers/podcast'
import { isPodcastMedia, type LibraryItemExpanded } from '../services/library-items'
import { trackList } from '../services/playback/sessions'
import { type ConcatTrack, fluentErrorMessage, runWithStderr, streamArgs, streamAudioCodec, writeConcatFile, writeFailure } from './ffmpeg-helpers'
import { hlsPlaylist } from './hls-playlist'

type StreamTrack = ConcatTrack & { metadata: { path: string; ext: string }; mimeType: string; codec: string | null; bitRate: number | null; channels: number | null }

const SEGMENT_LENGTH = 6
const MAX_SEEK_BACK_TIME = 30
const KILL_TIMEOUT_MS = 10_000 // legacy `waitCancelTranscode`: 20 polls of 500 ms
const STOP_TIMEOUT_MS = 2000

/** Legacy `secondsToTimestamp` (`utils/index.js:123`), for the log lines. */
function secondsToTimestamp(seconds: number): string {
  const minutes = Math.floor(seconds / 60)
  const hours = Math.floor(minutes / 60)
  const pad = (n: number) => String(n).padStart(2, '0')
  const secs = pad(Math.floor(seconds - minutes * 60))
  return hours ? `${hours}:${pad(minutes - hours * 60)}:${secs}` : `${minutes}:${secs}`
}

/** Legacy `chunks`: runs of consecutive segments as `'0-4'`, a single one as its number. */
function segmentChunks(segments: number[]): Array<number | string> {
  const runs: number[][] = []
  for (const seg of segments) {
    const run = runs.at(-1)
    if (run && run.at(-1)! + 1 === seg) run.push(seg)
    else runs.push([seg])
  }
  return runs.map((run) => (run.length === 1 ? run[0]! : `${run[0]}-${run.at(-1)}`))
}

export class Stream implements StreamHandle {
  readonly id: string
  isResetting = false
  /** Legacy `stream.on('closed')`. */
  onClosed: (() => void) | null = null

  private readonly tracks: StreamTrack[]
  private readonly totalDuration: number
  private readonly streamPath: string
  private readonly playlistPath: string
  private readonly concatFilesPath: string

  /** The current transcode, from `start()` until its child has exited. `done` never rejects. */
  private transcode: { controller: AbortController; done: Promise<void> } | null = null
  private loop: ReturnType<typeof setInterval> | undefined
  private resetTimer: ReturnType<typeof setTimeout> | undefined
  private closing: Promise<void> | null = null
  private stopped = false

  private forceAAC = false
  private isClientInitialized = false
  private isTranscodeComplete = false
  private readonly segmentsCreated = new Set<number>()
  private furthestSegmentCreated = 0

  constructor(
    private readonly ctx: PortContext,
    private readonly session: OpenPlaybackSession,
    private readonly item: LibraryItemExpanded,
    streamsPath: string,
    private startTime: number
  ) {
    this.id = session.id
    this.tracks = trackList(item, session.episodeId) as unknown as StreamTrack[] // stored audio file objects
    this.totalDuration = session.duration ?? 0
    this.streamPath = join(streamsPath, this.id)
    this.playlistPath = join(this.streamPath, 'output.m3u8')
    this.concatFilesPath = join(this.streamPath, 'files.txt')
  }

  get clientPlaylistUri(): string {
    return `/hls/${this.id}/output.m3u8`
  }

  private get segmentStartNumber(): number {
    return Math.floor(Math.max(this.startTime - MAX_SEEK_BACK_TIME, 0) / SEGMENT_LENGTH)
  }

  private get numSegments(): number {
    return Math.ceil(this.totalDuration / SEGMENT_LENGTH)
  }

  private get ended(): boolean {
    return this.stopped || this.closing !== null
  }

  toJSON(): Record<string, unknown> {
    const { media } = this.item
    const episode = isPodcastMedia(media) ? media.podcastEpisodes.find((ep) => ep.id === this.session.episodeId) : undefined
    return {
      id: this.id,
      userId: this.session.userId,
      libraryItem: libraryItemToOldJSONExpanded(this.item),
      episode: episode ? podcastEpisodeToOldJSONExpanded(episode, this.item.id) : null,
      segmentLength: SEGMENT_LENGTH,
      playlistPath: this.playlistPath,
      clientPlaylistUri: this.clientPlaylistUri,
      startTime: this.startTime,
      segmentStartNumber: this.segmentStartNumber,
      isTranscodeComplete: this.isTranscodeComplete
    }
  }

  async generatePlaylist(): Promise<string> {
    await mkdir(this.streamPath, { recursive: true })
    await writeFile(this.playlistPath, hlsPlaylist('output', this.totalDuration, SEGMENT_LENGTH, 'mpegts'))
    return this.clientPlaylistUri
  }

  /** The time the transcode restarts for when the player asks for a segment it will not reach soon, else null (legacy `false`). */
  async checkSegmentNumberRequest(segNum: number): Promise<number | null> {
    const segStartTime = segNum * SEGMENT_LENGTH
    if (this.segmentStartNumber > segNum) {
      logger.warn(`[STREAM] Segment #${segNum} Request is before starting segment number #${this.segmentStartNumber} - Reset Transcode`)
    } else {
      if (this.isTranscodeComplete || !this.furthestSegmentCreated) return null
      const distance = segNum - this.furthestSegmentCreated
      if (!(distance > 10)) return null
      logger.info(`Segment #${segNum} requested is ${distance} segments from latest (${secondsToTimestamp(segStartTime)}) - Reset Transcode`)
    }
    await this.reset(segStartTime - SEGMENT_LENGTH * 5)
    return segStartTime
  }

  /** Runs one transcode; resolves when it is over. Never rejects: a failure closes the stream. */
  start(): Promise<void> {
    if (this.ended) return Promise.resolve()
    const controller = new AbortController()
    const { signal } = controller
    const transcode = { controller, done: Promise.resolve() }
    this.transcode = transcode
    const run = this.runTranscode(signal)
    // Only what runs until the child has exited: `close()` waits for it and is itself called below.
    transcode.done = run.then(
      () => {},
      () => {}
    )
    return run
      .then(
        (error) => error,
        (error: unknown) => (error instanceof Error ? error.message : String(error)) // fluent's 'error' for a spawn failure
      )
      .then((error) => {
        if (this.transcode === transcode) this.transcode = null
        if (signal.aborted || error === 'killed') {
          logger.info('[FFMPEG] Transcode Killed')
          if (this.transcode === null) clearInterval(this.loop)
          return
        }
        return error === null ? this.onEnd() : this.onError(error)
      })
      .catch((error) => logger.error(`[STREAM] ${this.id} failed`, error))
  }

  async reset(time: number): Promise<void> {
    if (this.ended) return
    if (this.isResetting) {
      logger.info(`[STREAM] Stream ${this.id} already resetting`)
      return
    }
    this.isResetting = true
    if (!(await this.killTranscode(KILL_TIMEOUT_MS))) logger.error('[STREAM] Transcode never closed...')
    if (this.ended) return

    this.isTranscodeComplete = false
    this.startTime = Math.max(0, time)
    logger.info(`Stream Reset New Start Time ${secondsToTimestamp(this.startTime)}`)
    void this.start()
  }

  /** Overlapping and later calls share the first one's outcome, so clients get one event. */
  close(errorMessage: string | null = null): Promise<void> {
    if (this.stopped) return Promise.resolve()
    return (this.closing ??= this.closeOnce(errorMessage))
  }

  /** Shutdown only: kill the child, clear timers; no event, no file removed. */
  async stop(): Promise<void> {
    this.stopped = true
    clearTimeout(this.resetTimer)
    await this.killTranscode(STOP_TIMEOUT_MS)
  }

  private async closeOnce(errorMessage: string | null): Promise<void> {
    clearTimeout(this.resetTimer)
    logger.info('Closing Stream', this.id)
    // Legacy does not wait: a segment still being written would keep the folder alive.
    await this.killTranscode(KILL_TIMEOUT_MS)
    try {
      await rm(this.streamPath, { recursive: true, force: true })
      logger.info('Deleted session data', this.streamPath)
    } catch (error) {
      logger.error('Failed to delete session data', error)
    }
    if (errorMessage) this.clientEmit('stream_error', { id: this.id, error: errorMessage.trim() })
    else this.clientEmit('stream_closed', this.id)
    this.onClosed?.()
  }

  /** Stops the check loop, kills the child and waits for its exit. False when it is still there after `timeoutMs`. */
  private async killTranscode(timeoutMs: number): Promise<boolean> {
    clearInterval(this.loop)
    if (!this.transcode) return true
    const { controller, done } = this.transcode
    controller.abort()
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<false>((resolve) => (timer = setTimeout(() => resolve(false), timeoutMs)))
    const exited = await Promise.race([done.then(() => true), timeout])
    clearTimeout(timer)
    return exited
  }

  /** Resolves null when ffmpeg finished, `'killed'` when this server ended it, else legacy's error text. */
  private async runTranscode(signal: AbortSignal): Promise<string | null> {
    logger.info(`[STREAM] START STREAM - Num Segments: ${this.numSegments}`)
    this.furthestSegmentCreated = 0

    const adjustedStartTime = Math.max(this.startTime - MAX_SEEK_BACK_TIME, 0)
    const trackStartTime = await writeConcatFile(this.tracks, this.concatFilesPath, adjustedStartTime)
    if (signal.aborted || this.ended) return 'killed'
    if (trackStartTime === null) return 'Failed to write stream concat file'
    if (adjustedStartTime > 0) {
      logger.info(`[STREAM] Starting Stream at startTime ${secondsToTimestamp(adjustedStartTime)} (User startTime ${secondsToTimestamp(this.startTime)}) and Segment #${this.segmentStartNumber}`)
    }

    const firstTrack = this.tracks[0] ?? null
    const audioCodec = this.audioCodec()
    if (audioCodec === 'aac') logger.debug(`[Stream] Forcing AAC for tracks with mime type ${firstTrack?.mimeType} and codec ${firstTrack?.codec}`)
    const args = streamArgs({
      concatFilePath: this.concatFilesPath,
      adjustedStartTime,
      trackStartTime,
      isDev: this.ctx.config.isDev,
      audioCodec,
      firstTrack,
      segmentStartNumber: this.segmentStartNumber,
      streamPath: this.streamPath,
      finalPlaylistPath: join(this.streamPath, 'final-output.m3u8')
    })
    const { result, stderr } = await runWithStderr(this.ctx.deps().media, args, { signal, onStart: (command) => this.onStart(command) }, (line) => logger.info(line))
    if (result.killed) return 'killed'
    return fluentErrorMessage(result, stderr) ?? writeFailure(stderr)
  }

  private audioCodec(): 'copy' | 'aac' {
    const track = this.tracks[0]
    return streamAudioCodec(this.forceAAC, track?.mimeType ?? null, track?.codec ?? null)
  }

  private onStart(command: string): void {
    logger.info('[INFO] FFMPEG transcoding started with command: ' + command)
    logger.info('')
    if (!this.isResetting) return this.startLoop()
    // AAC encode is much slower
    this.resetTimer = setTimeout(
      () => {
        logger.info('[STREAM] Clearing isResetting')
        this.isResetting = false
        this.startLoop()
      },
      this.forceAAC ? 3000 : 500
    )
  }

  private onEnd(): void {
    logger.info('[FFMPEG] Transcoding ended')
    // For very small fast load
    this.notifyClientReady()
    this.isTranscodeComplete = true
    clearInterval(this.loop)
  }

  private async onError(message: string): Promise<void> {
    logger.error('Ffmpeg Err', '"' + message + '"')
    // Legacy's workaround for https://github.com/advplyr/audiobookshelf/issues/172 and https://github.com/advplyr/audiobookshelf/issues/2157
    const suggestsReEncode = message.startsWith('ffmpeg exited with code 1') && !message.includes('No such file or directory')
    const isAACEncodable = ['mp4', 'm4a', 'm4b'].includes(this.tracks[0]?.metadata.ext.slice(1) ?? '')
    if (this.audioCodec() !== 'copy' || !isAACEncodable || !suggestsReEncode) return this.close(message)
    logger.info(`[Stream] Re-attempting stream with AAC encode`)
    this.forceAAC = true
    // A copy that fails right after a reset: that reset is over, or this one would be refused.
    clearTimeout(this.resetTimer)
    this.isResetting = false
    return this.reset(this.startTime)
  }

  private startLoop(): void {
    this.clientEmit('stream_progress', { stream: this.id, chunks: [], numSegments: 0, percent: '0%' })
    clearInterval(this.loop)
    const loop = setInterval(() => {
      if (!this.isTranscodeComplete) {
        void this.checkFiles()
      } else {
        logger.info(`[Stream] ${this.session.displayTitle} sending stream_ready`)
        this.clientEmit('stream_ready', undefined)
        clearInterval(loop)
      }
    }, 2000)
    this.loop = loop
  }

  private async checkFiles(): Promise<void> {
    try {
      const files = await readdir(this.streamPath)
      if (this.ended) return
      for (const file of files) if (extname(file) === '.ts') this.segmentsCreated.add(Number(basename(file, '.ts').split('-')[1]))
      if (!this.segmentsCreated.size) {
        logger.warn('No Segments')
        return
      }
      if (this.segmentsCreated.size > 6) this.notifyClientReady()

      const segments = [...this.segmentsCreated].sort((a, b) => a - b)
      this.furthestSegmentCreated = Math.max(this.furthestSegmentCreated, segments.at(-1)!)
      const percent = ((this.segmentsCreated.size * 100) / this.numSegments).toFixed(2) + '%'
      logger.info('[STREAM-CHECK] Check Files', this.segmentsCreated.size, 'of', this.numSegments, percent, `Furthest Segment: ${this.furthestSegmentCreated}`)
      this.clientEmit('stream_progress', { stream: this.id, percent, chunks: segmentChunks(segments), numSegments: this.numSegments })
    } catch (error) {
      if (this.ended) return
      logger.error('Failed checking files', error)
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') void this.close('Failed to read stream folder')
    }
  }

  private notifyClientReady(): void {
    if (this.isClientInitialized) return
    this.isClientInitialized = true
    logger.info(`[STREAM] ${this.id} notifying client that stream is ready`)
    this.clientEmit('stream_open', this.toJSON())
  }

  /** Emits nothing once the server is stopping. Never throws: it runs in timers. */
  private clientEmit(event: string, data: unknown): void {
    if (this.stopped) return
    try {
      this.ctx.ports().realtime.clientEmitter(this.session.userId!, event, data)
    } catch (error) {
      logger.error(`[STREAM] Failed to emit ${event}`, error)
    }
  }
}
