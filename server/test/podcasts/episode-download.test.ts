import { describe, expect, test } from 'bun:test'
import type { RssPodcastEpisode } from '../../src/lib/podcast-feed'
import { sanitizeFilename } from '../../src/lib/upload-path'
import type { EpisodeDownloadJSON } from '../../src/ports'
import { PodcastEpisodeDownload } from '../../src/podcasts/episode-download'
import { podcastItem, rssEpisode } from './download-fixtures'

const KEYS: (keyof EpisodeDownloadJSON)[] = [
  'id', 'episodeDisplayTitle', 'url', 'libraryItemId', 'libraryId', 'isFinished', 'failed', 'appendRandomId', 'startedAt', 'createdAt', 'finishedAt',
  'podcastTitle', 'podcastExplicit', 'season', 'episode', 'episodeType', 'publishedAt', 'guid'
]

describe('PodcastEpisodeDownload', () => {
  test('toJSONForClient keys and values match legacy', () => {
    const dl = PodcastEpisodeDownload.create(rssEpisode(), podcastItem(), true, 'lib-1')
    const json = dl.toJSONForClient()
    expect(Object.keys(json)).toEqual(KEYS)
    expect(json).toEqual({
      id: dl.id, episodeDisplayTitle: 'Episode 1', url: 'https://feed.test/ep1.mp3', libraryItemId: 'item-1', libraryId: 'lib-1', isFinished: false, failed: false, appendRandomId: false,
      startedAt: null, createdAt: dl.createdAt, finishedAt: null, podcastTitle: 'Show', podcastExplicit: true, season: '2', episode: '7', episodeType: 'full',
      publishedAt: Date.parse('2024-10-01T10:00:00Z'), guid: 'guid-1'
    })
    expect(dl.id).toMatch(/^[0-9a-f-]{36}$/)
    expect(dl.isAutoDownload).toBe(true)

    const bare = { enclosure: { url: 'https://feed.test/x.mp3' } } as unknown as RssPodcastEpisode
    const sparse = PodcastEpisodeDownload.create(bare, podcastItem({ title: null, explicit: null }), false, null).toJSONForClient()
    expect(Object.keys(sparse)).toEqual(KEYS)
    expect(sparse).toMatchObject({ episodeDisplayTitle: null, libraryId: null, podcastTitle: null, podcastExplicit: false, season: null, episode: null, episodeType: 'full', publishedAt: null, guid: null })
    expect(PodcastEpisodeDownload.create(rssEpisode(), podcastItem(), false, '').toJSONForClient().libraryId).toBeNull()
  })

  test('url is encodeURI\'d unless already encoded', () => {
    const url = (u: string) => PodcastEpisodeDownload.create(rssEpisode({ enclosure: { url: u } }), podcastItem(), false, null).url
    expect(url('https://a/b c.mp3')).toBe('https://a/b%20c.mp3')
    expect(url('https://a/b%20c.mp3')).toBe('https://a/b%20c.mp3')
  })

  test('an undecodable url or a missing enclosure url throws', () => {
    expect(() => PodcastEpisodeDownload.create(rssEpisode({ enclosure: { url: 'https://a/100%.mp3' } }), podcastItem(), false, null)).toThrow(URIError)
    expect(() => PodcastEpisodeDownload.create(rssEpisode({ enclosure: {} as never }), podcastItem(), false, null)).toThrow(TypeError)
  })

  test('fileExtension', () => {
    const ext = (u: string) => PodcastEpisodeDownload.create(rssEpisode({ enclosure: { url: u } }), podcastItem(), false, null).fileExtension
    expect(ext('https://a/ep.M4A?x=1')).toBe('m4a')
    expect(ext('https://a/ep.php')).toBe('mp3')
    expect(ext('https://a/ep')).toBe('mp3')
  })

  test('targetFilename and targetPath', () => {
    const dl = PodcastEpisodeDownload.create(rssEpisode({ title: '  a/b: c  ' }), podcastItem(), false, null)
    expect(dl.targetFilename).toBe(sanitizeFilename('a/b: c.mp3') as string)
    expect(dl.targetRelPath).toBe(dl.targetFilename)
    expect(dl.targetPath).toBe(`/podcasts/Show/${dl.targetFilename}`)
    expect(dl.episodeTitle).toBe('  a/b: c  ')
    dl.setAppendRandomId(true)
    expect(dl.appendRandomId).toBe(true)
    expect(dl.targetFilename).toBe(sanitizeFilename(`a/b: c (${dl.id}).mp3`) as string)
    expect(dl.targetPath).toBe(`/podcasts/Show/${dl.targetFilename}`)
    expect(PodcastEpisodeDownload.create(rssEpisode({ title: '' }), podcastItem(), false, null).targetFilename).toBe('.mp3')
    expect(PodcastEpisodeDownload.create(rssEpisode(), podcastItem({}, '/podcasts/Show/'), false, null).targetPath).toBe('/podcasts/Show/Episode 1.mp3')
  })

  test.each(['x'.repeat(300), '長い題名'.repeat(80), '😀'.repeat(140)])('the random id survives a title that is too long for a file name (%#)', (title) => {
    const dl = PodcastEpisodeDownload.create(rssEpisode({ title }), podcastItem(), false, null)
    dl.setAppendRandomId(true)
    expect(dl.targetFilename).toEndWith(` (${dl.id}).mp3`)
    expect(title).toStartWith(dl.targetFilename.slice(0, -` (${dl.id}).mp3`.length))
    expect(Buffer.byteLength(dl.targetFilename)).toBeLessThanOrEqual(255)
    expect(Buffer.byteLength(dl.targetFilename)).toBeGreaterThan(120)
  })

  test('a long Chinese title fits 255 UTF-8 bytes and keeps its extension (upstream #4121)', () => {
    const { targetFilename } = PodcastEpisodeDownload.create(rssEpisode({ title: '时事大家谈'.repeat(30) }), podcastItem(), false, null)
    expect(targetFilename).toBe(`${'时事大家谈'.repeat(30).slice(0, 83)}.mp3`)
  })

  test('tempFilename is a dot file with the extension, fits 255 bytes and does not change with the random id', () => {
    const create = (title: string) => PodcastEpisodeDownload.create(rssEpisode({ title }), podcastItem(), false, null)
    const dl = create('One')
    dl.setAppendRandomId(true)
    expect(dl.tempPath).toBe('/podcasts/Show/.One.download.mp3')
    expect(create('').tempFilename).toBe('..download.mp3')
    for (const title of ['x'.repeat(300), '长'.repeat(200), '😀'.repeat(140)]) {
      const { tempFilename } = create(title)
      expect(tempFilename).toMatch(/^\..+\.download\.mp3$/u)
      expect(Buffer.byteLength(tempFilename)).toBeLessThanOrEqual(255)
    }
  })

  test('pubYear is the local-time year of publishedAt, or null', () => {
    const at = Date.parse('2024-12-31T23:30:00Z')
    expect(PodcastEpisodeDownload.create(rssEpisode({ publishedAt: at }), podcastItem(), false, null).pubYear).toBe(new Date(at).getFullYear())
    expect(PodcastEpisodeDownload.create(rssEpisode({ publishedAt: null }), podcastItem(), false, null).pubYear).toBeNull()
  })

  test('setFinished(false) sets isFinished, failed, finishedAt; setFinished(true) is not failed', () => {
    const dl = PodcastEpisodeDownload.create(rssEpisode(), podcastItem(), false, null)
    const before = Date.now()
    dl.setFinished(false)
    expect([dl.isFinished, dl.failed]).toEqual([true, true])
    expect(dl.finishedAt).toBeGreaterThanOrEqual(before)
    dl.setFinished(true)
    expect([dl.isFinished, dl.failed]).toEqual([true, false])
  })
})
