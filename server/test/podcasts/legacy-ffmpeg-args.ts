import { PassThrough } from 'node:stream'
import type { PodcastEpisodeDownload } from '../../src/podcasts/episode-download'
import type { PodcastExpanded } from '../../src/services/library-items'

// legacy CommonJS
const Ffmpeg = (await import('../../../legacy/server/libs/fluentFfmpeg')).default as unknown as (input: unknown) => any

/** Legacy's fluent command for an episode download, built exactly as `ffmpegHelpers.js:153-196` builds it; fluent's own argument array (input `pipe:0`). */
export function legacyEpisodeDownloadArgs(podcastEpisodeDownload: PodcastEpisodeDownload): string[] {
  const ffmpeg = Ffmpeg(new PassThrough())
  ffmpeg.addOption('-loglevel debug') // Debug logs printed on error
  ffmpeg.outputOptions('-c:a', 'copy', '-map', '0:a', '-metadata', 'podcast=1')

  const podcast = podcastEpisodeDownload.libraryItem.media as PodcastExpanded
  const podcastEpisode = podcastEpisodeDownload.rssPodcastEpisode

  const taggings: Record<string, any> = {
    album: podcast.title,
    'album-sort': podcast.title,
    artist: podcast.author,
    'artist-sort': podcast.author,
    comment: podcastEpisode.description,
    subtitle: podcastEpisode.subtitle,
    disc: podcastEpisode.season,
    genre: podcast.genres!.length ? podcast.genres!.join(';') : null,
    language: podcast.language,
    MVNM: podcast.title,
    MVIN: podcastEpisode.episode,
    track: podcastEpisode.episode,
    'series-part': podcastEpisode.episode,
    title: podcastEpisode.title,
    'title-sort': podcastEpisode.title,
    year: podcastEpisodeDownload.pubYear,
    date: podcastEpisode.pubDate,
    releasedate: podcastEpisode.pubDate,
    'itunes-id': podcast.itunesId,
    'podcast-type': podcast.podcastType,
    'episode-type': podcastEpisode.episodeType
  }

  for (const tag in taggings) {
    if (taggings[tag]) {
      if (taggings[tag].length > 10000) taggings[tag] = taggings[tag].slice(0, 10000)
      ffmpeg.addOption('-metadata', `${tag}=${taggings[tag]}`)
    }
  }

  ffmpeg.addOutput(podcastEpisodeDownload.targetPath)
  return ffmpeg._getArguments()
}
