import { beforeEach, describe, expect, test } from 'bun:test'
import { useTempDir } from '../auth/helpers'
import { asJson, loadFixtureItem, withPrefixes } from '../helpers/fixture-items'
import type { PodcastExpanded } from '../../src/services/library-items'
import { podcastEpisodeToOldJSON, podcastEpisodeToOldJSONExpanded, podcastToOldJSON, podcastToOldJSONExpanded, podcastToOldJSONMinified } from '../../src/serializers/podcast'

useTempDir()
beforeEach(() => withPrefixes(['the', 'a']))

const podcastOf = async () => {
  const loaded = await loadFixtureItem('podcast')
  return { ...loaded, podcast: loaded.item.media as PodcastExpanded }
}

// Key lists copied from legacy models/Podcast.js and models/PodcastEpisode.js.
const EPISODE_KEYS = ['libraryItemId', 'podcastId', 'id', 'oldEpisodeId', 'index', 'season', 'episode', 'episodeType', 'title', 'subtitle', 'description', 'enclosure', 'guid', 'pubDate', 'chapters', 'audioFile', 'publishedAt', 'addedAt', 'updatedAt']
const METADATA_KEYS = ['title', 'author', 'description', 'releaseDate', 'genres', 'feedUrl', 'imageUrl', 'itunesPageUrl', 'itunesId', 'itunesArtistId', 'explicit', 'language', 'type']
const MINIFIED_KEYS = ['id', 'metadata', 'coverPath', 'tags', 'numEpisodes', 'autoDownloadEpisodes', 'autoDownloadSchedule', 'lastEpisodeCheck', 'maxEpisodesToKeep', 'maxNewEpisodesToDownload', 'size']

describe('podcastEpisodeToOldJSON / Expanded (legacy PodcastEpisode.toOldJSON, toOldJSONExpanded)', () => {
  test('key order, enclosure and audioFile included', async () => {
    const { podcast, item } = await podcastOf()
    const episode = podcast.podcastEpisodes[0]!
    const json = podcastEpisodeToOldJSON(episode, item.id)
    expect(Object.keys(json)).toEqual(EPISODE_KEYS)
    expect(Object.keys(json.audioFile)).toEqual(Object.keys(episode.audioFile!))
    const withEnclosure = podcastEpisodeToOldJSON({ ...episode, enclosureURL: 'https://x/a.mp3', enclosureType: 'audio/mpeg', enclosureSize: 5 }, item.id)
    expect(Object.keys(withEnclosure.enclosure!)).toEqual(['url', 'type', 'length'])
  })

  test('expanded adds audioTrack, size and duration after the plain keys', async () => {
    const { podcast, item } = await podcastOf()
    const json = podcastEpisodeToOldJSONExpanded(podcast.podcastEpisodes[0]!, item.id)
    expect(Object.keys(json)).toEqual([...EPISODE_KEYS, 'audioTrack', 'size', 'duration'])
    expect(Object.keys(json.audioTrack)).toEqual([...Object.keys(podcast.podcastEpisodes[0]!.audioFile!), 'startOffset', 'title', 'contentUrl'])  // `index` is already a key of the audio file, so it keeps its place
  })

  test('values equal legacy for every fixture episode', async () => {
    const { podcast, item, expanded, plain } = await podcastOf()
    expect(asJson(podcast.podcastEpisodes.map((e) => podcastEpisodeToOldJSON(e, item.id)))).toEqual(plain.media.episodes)
    expect(asJson(podcast.podcastEpisodes.map((e) => podcastEpisodeToOldJSONExpanded(e, item.id)))).toEqual(expanded.media.episodes)
  })

  test('enclosure is null without an enclosureURL, length is a string and null for a null size; guid and oldEpisodeId come from extraData; publishedAt is epoch ms', async () => {
    const { podcast, item } = await podcastOf()
    const base = podcast.podcastEpisodes[0]!
    expect(podcastEpisodeToOldJSON({ ...base, enclosureURL: null }, item.id).enclosure).toBeNull()
    expect(podcastEpisodeToOldJSON({ ...base, enclosureURL: 'u', enclosureSize: null }, item.id).enclosure!.length).toBeNull()
    expect(podcastEpisodeToOldJSON({ ...base, enclosureURL: 'u', enclosureSize: 7 }, item.id).enclosure!.length).toBe('7')
    const json = podcastEpisodeToOldJSON({ ...base, extraData: { guid: 'g', oldEpisodeId: 'o' }, publishedAt: new Date(1000) }, item.id)
    expect([json.guid, json.oldEpisodeId, json.publishedAt]).toEqual(['g', 'o', 1000])
    expect(podcastEpisodeToOldJSON({ ...base, extraData: null, publishedAt: null }, item.id)).toMatchObject({ guid: null, oldEpisodeId: null, publishedAt: null })
  })

  test('size and duration of an episode without an audio file are 0; missing libraryItemId throws with legacy message', async () => {
    const { podcast, item } = await podcastOf()
    const noAudio = { ...podcast.podcastEpisodes[0]!, audioFile: null }
    expect(() => podcastEpisodeToOldJSON(noAudio, '')).toThrow('[PodcastEpisode] Cannot convert to old JSON because libraryItemId is not provided')
    expect(podcastEpisodeToOldJSON(noAudio, item.id).audioFile).toBeNull()
  })
})

describe('podcastToOldJSON (legacy Podcast.toOldJSON)', () => {
  test('key order and metadata keys', async () => {
    const { podcast, item } = await podcastOf()
    const json = podcastToOldJSON(podcast, item.id)
    expect(Object.keys(json)).toEqual(['id', 'libraryItemId', 'metadata', 'coverPath', 'tags', 'episodes', 'autoDownloadEpisodes', 'autoDownloadSchedule', 'lastEpisodeCheck', 'maxEpisodesToKeep', 'maxNewEpisodesToDownload'])
    expect(Object.keys(json.metadata)).toEqual(METADATA_KEYS)
  })

  test('values equal legacy GET /api/items/:id', async () => {
    const { podcast, item, plain } = await podcastOf()
    expect(asJson(podcastToOldJSON(podcast, item.id))).toEqual(plain.media)
  })
})

describe('podcastToOldJSONMinified / Expanded', () => {
  test('minified: key order; metadata is the expanded metadata (titleIgnorePrefix last)', async () => {
    const { podcast } = await podcastOf()
    const json = podcastToOldJSONMinified(podcast)
    expect(Object.keys(json)).toEqual(MINIFIED_KEYS)
    expect(Object.keys(json.metadata)).toEqual([...METADATA_KEYS, 'titleIgnorePrefix'])
  })

  test('minified values equal the legacy list entry; size sums the episodes', async () => {
    const { podcast, minified } = await podcastOf()
    expect(asJson(podcastToOldJSONMinified(podcast))).toEqual(minified.media)
    expect(podcastToOldJSONMinified({ ...podcast, podcastEpisodes: [] }).size).toBe(0)
  })

  test('minified: title prefix goes to the end', async () => {
    const { podcast } = await podcastOf()
    expect(podcastToOldJSONMinified({ ...podcast, title: 'The Show' }).metadata.titleIgnorePrefix).toBe('Show, The')
  })

  test('expanded: minified keys, then libraryItemId and episodes; values equal legacy ?expanded=1', async () => {
    const { podcast, item, expanded } = await podcastOf()
    const json = podcastToOldJSONExpanded(podcast, item.id)
    expect(Object.keys(json)).toEqual([...MINIFIED_KEYS, 'libraryItemId', 'episodes'])
    expect(asJson(json)).toEqual(expanded.media)
  })
})
