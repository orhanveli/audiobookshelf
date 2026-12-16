import { basename } from 'node:path'
import type { AppConfig } from '../config'
import { logger } from '../lib/logger'
import { safeFetchOk, type SafeFetchHooks } from '../lib/safe-fetch'
import type { FfmpegResult, FfmpegRunner } from '../media/ffmpeg'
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

/** The ffmpeg arguments legacy's fluent command produces for this download, input `pipe:0` (`ffmpegHelpers.js:153-196`). */
export function episodeDownloadArgs(dl: PodcastEpisodeDownload): string[] {
  const podcast = dl.libraryItem.media as PodcastExpanded
  const ep = dl.rssPodcastEpisode
  const taggings: Record<string, string | number | null | undefined> = {
    album: podcast.title,
    'album-sort': podcast.title,
    artist: podcast.author,
    'artist-sort': podcast.author,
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
    date: ep.pubDate,
    releasedate: ep.pubDate,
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
  return ['-i', 'pipe:0', '-y', '-loglevel', 'debug', '-c:a', 'copy', '-map', '0:a', '-metadata', 'podcast=1', ...metadata, dl.targetPath]
}

// shortcut: copy of `media/ffmpeg.ts`'s private `fluentError` (SH-only file, areas may not export from it); drop when it is exported.
const extractError = (lines: string[]) => lines.reduce<string[]>((messages, line) => (line.startsWith(' ') || line.startsWith('[') ? [] : [...messages, line]), []).join('\n')
const fluentError = (result: FfmpegResult) =>
  result.killed ? 'Error: ffmpeg was killed with signal SIGKILL' : `Error: ffmpeg exited with code ${result.code}: ${extractError(result.stderrTail)}`

/**
 * Legacy `ffmpegHelpers.downloadPodcastEpisode` (`:107-232`): the two User-Agents in turn (a request error on both answers
 * `isRequestError`, never retried), then ffmpeg copies the body from stdin with the tags. Never rejects.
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
      if (userAgent === USER_AGENTS.at(-1) || signal?.aborted) {
        logger.error(`[ffmpegHelpers] All User-Agent attempts failed for url "${dl.url}"`, error)
        break
      }
    }
  }
  if (!response) return { success: false, isRequestError: true }

  const finalSizeInBytes = Number(dl.rssPodcastEpisode.enclosure?.length || 0)
  const stderrLines: string[] = []
  try {
    const result = await runner.ffmpeg(episodeDownloadArgs(dl), {
      signal,
      stdin: response.body ?? undefined,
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
    if (result.code === 0 && !result.killed) {
      logger.debug(`[FfmpegHelpers] downloadPodcastEpisode: Complete`)
      return { success: true }
    }
    logger.error(`[FfmpegHelpers] downloadPodcastEpisode: Error ${fluentError(result)}`)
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
