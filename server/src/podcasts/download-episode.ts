import { basename } from 'node:path'
import type { AppConfig } from '../config'
import { logger } from '../lib/logger'
import { safeFetchOk, type SafeFetchHooks } from '../lib/safe-fetch'
import { fluentError, type FfmpegRunner } from '../media/ffmpeg'
import type { PodcastExpanded } from '../services/library-items'
import type { PodcastEpisodeDownload } from './episode-download'

export interface DownloadNet {
  ssrf: AppConfig['ssrf']
  podcastDownloadTimeout: number
  hooks?: SafeFetchHooks
}

// Some podcasts fail due to user agent strings (legacy issues #3246: needs iTMS, #4401: needs no iTMS)
const USER_AGENTS = ['audiobookshelf (+https://audiobookshelf.org; like iTMS)', 'audiobookshelf (+https://audiobookshelf.org)']
const MAX_TAG_LENGTH = 10000

/** ISO 8601 in UTC, as ID3 asks for (upstream #4453); a text that is no date stays. The `Z` keeps the time right when the tag is read back. */
function isoDate(pubDate: string): string {
  const date = new Date(pubDate || NaN) // the client's null is no date, not 1970
  return isNaN(date.valueOf()) ? pubDate : date.toISOString().replace('.000Z', 'Z')
}

/** The ffmpeg arguments legacy's fluent command produces for this download plus `album_artist` and with ISO dates, input `pipe:0` (`ffmpegHelpers.js:153-196`), written to `tempPath`. */
export function episodeDownloadArgs(dl: PodcastEpisodeDownload): string[] {
  const podcast = dl.libraryItem.media as PodcastExpanded
  const ep = dl.rssPodcastEpisode
  const taggings: Record<string, string | number | null | undefined> = {
    album: podcast.title,
    'album-sort': podcast.title,
    artist: podcast.author,
    'artist-sort': podcast.author,
    album_artist: podcast.author, // not in legacy: other media servers group by it (upstream #5886)
    comment: ep.description,
    subtitle: ep.subtitle,
    disc: ep.season,
    genre: podcast.genres?.length ? podcast.genres.join(';') : null,
    language: podcast.language,
    MVNM: podcast.title,
    MVIN: ep.episode,
    track: ep.episode,
    'series-part': ep.episode,
    title: ep.title,
    'title-sort': ep.title,
    year: dl.pubYear,
    date: isoDate(ep.pubDate),
    releasedate: isoDate(ep.pubDate),
    'itunes-id': podcast.itunesId,
    'podcast-type': podcast.podcastType,
    'episode-type': ep.episodeType
  }
  const metadata: string[] = []
  for (const [tag, value] of Object.entries(taggings)) {
    if (!value) continue
    let text = String(value)
    if (typeof value === 'string' && value.length > MAX_TAG_LENGTH) {
      logger.warn(`[ffmpegHelpers] Episode download tag "${tag}" is too long (${value.length} characters) - trimming it down`)
      text = value.slice(0, MAX_TAG_LENGTH)
    }
    metadata.push('-metadata', `${tag}=${text}`)
  }
  // fluent's layout: input, `-y` (file output), output options in the order added, output path
  return ['-i', 'pipe:0', '-y', '-loglevel', 'debug', '-c:a', 'copy', '-map', '0:a', '-metadata', 'podcast=1', ...metadata, dl.tempPath]
}

/** `body` unchanged, with `onError` told when reading it fails: ffmpeg takes a stdin that breaks off for the end of the input and exits 0. */
function reportErrors(body: ReadableStream<Uint8Array>, onError: (error: unknown) => void): ReadableStream<Uint8Array> {
  const reader = body.getReader()
  return new ReadableStream<Uint8Array>({
    async pull(out) {
      try {
        const { done, value } = await reader.read()
        if (done) out.close()
        else out.enqueue(value)
      } catch (error) {
        onError(error)
        throw error
      }
    },
    cancel: (reason) => reader.cancel(reason)
  })
}

/**
 * Legacy `ffmpegHelpers.downloadPodcastEpisode` (`:107-232`): the two User-Agents in turn (a request error on both answers
 * `isRequestError`, never retried), then ffmpeg copies the body from stdin with the tags. A body that breaks off or stalls is a
 * failed download whatever ffmpeg answers. Never rejects.
 * `signal` aborts the request and the ffmpeg run (the server stopping); once aborted no further User-Agent is tried.
 */
export async function downloadPodcastEpisode(dl: PodcastEpisodeDownload, runner: FfmpegRunner, net: DownloadNet, signal?: AbortSignal): Promise<{ success: boolean; isRequestError?: true }> {
  // ends the response when ffmpeg is done with it (an early exit leaves the body unread)
  const done = new AbortController()
  const requestSignal = signal ? AbortSignal.any([signal, done.signal]) : done.signal
  let response: Response | null = null
  for (const userAgent of USER_AGENTS) {
    try {
      response = await safeFetchOk(dl.url, { headers: { Accept: '*/*', 'User-Agent': userAgent }, timeoutMs: net.podcastDownloadTimeout, signal: requestSignal }, net.ssrf, net.hooks)
      logger.debug(`[ffmpegHelpers] Successfully connected with User-Agent: ${userAgent}`)
      break
    } catch (error) {
      logger.warn(`[ffmpegHelpers] Failed to download podcast episode with User-Agent "${userAgent}" for url "${dl.url}"`, (error as Error).message)
      if (signal?.aborted) break // the server is stopping: no other User-Agent, not a failed download
      if (userAgent === USER_AGENTS.at(-1)) logger.error(`[ffmpegHelpers] All User-Agent attempts failed for url "${dl.url}"`, error)
    }
  }
  if (!response) return { success: false, isRequestError: true }

  const finalSizeInBytes = Number(dl.rssPodcastEpisode.enclosure?.length || 0)
  const stderrLines: string[] = []
  let streamError: Error | undefined
  try {
    const result = await runner.ffmpeg(episodeDownloadArgs(dl), {
      signal,
      stdin: response.body ? reportErrors(response.body, (error) => (streamError = error as Error)) : undefined,
      onStderrLine: (line) => stderrLines.push(line),
      onStart: (cmd) => logger.debug(`[FfmpegHelpers] downloadPodcastEpisode: Cmd: ${cmd}`),
      onProgress: (progress) => {
        let progressPercent = 0
        if (finalSizeInBytes && progress.targetSize && !isNaN(progress.targetSize)) {
          progressPercent = Math.min(1, progress.targetSize / Math.floor(finalSizeInBytes / 1000)) * 100
        }
        logger.debug(`[FfmpegHelpers] downloadPodcastEpisode: Progress estimate ${progressPercent.toFixed(0)}% (${progress.targetSize || 'N/A'} KB) for "${dl.url}"`)
      }
    })
    if (result.code === 0 && !result.killed && !streamError) {
      logger.debug(`[FfmpegHelpers] downloadPodcastEpisode: Complete`)
      return { success: true }
    }
    logger.error(`[FfmpegHelpers] downloadPodcastEpisode: Error ${streamError && !result.killed ? `Error: Input stream error: ${streamError.message}` : fluentError(result)}`)
  } catch (error) {
    logger.error(`[FfmpegHelpers] downloadPodcastEpisode: Error ${error}`)
  } finally {
    done.abort()
  }
  if (stderrLines.length) logger.error(`Full stderr dump for episode url "${dl.url}": ${stderrLines.join('\n')}`)
  return { success: false }
}

/**
 * Legacy `fileUtils.downloadFile(url, filepath)` (`:309-354`) without a content-type filter: the untagged retry. One User-Agent,
 * a 30 s idle timeout, guarded like every download (`safeFetchOk`). Rejects on failure (logged as legacy for a request error).
 */
export async function downloadFile(url: string, filepath: string, net: DownloadNet, signal?: AbortSignal): Promise<void> {
  logger.debug(`[fileUtils] Downloading file to ${filepath}`)
  let response: Response
  try {
    response = await safeFetchOk(url, { headers: { 'User-Agent': 'audiobookshelf (+https://audiobookshelf.org)' }, timeoutMs: 30000, signal }, net.ssrf, net.hooks)
  } catch (error) {
    logger.error(`[fileUtils] Failed to download file "${filepath}"`, error)
    throw error
  }
  const totalSize = parseInt(response.headers.get('content-length') ?? '', 10)
  let downloadedSize = 0
  let lastProgress = 0
  const counted = response.body?.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, out) {
        downloadedSize += chunk.length
        const progress = totalSize ? Math.round((downloadedSize / totalSize) * 100) : 0
        if (progress >= lastProgress + 5) {
          logger.debug(`[fileUtils] File "${basename(filepath)}" download progress: ${progress}% (${downloadedSize}/${totalSize} bytes)`)
          lastProgress = progress
        }
        out.enqueue(chunk)
      }
    })
  )
  await Bun.write(filepath, new Response(counted ?? null))
}
