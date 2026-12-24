import type { FeedEpisodeRow, FeedRow } from '../db/schema'

// Legacy `models/Feed.js` and `models/FeedEpisode.js`. Key order is part of the contract with clients and the parity suite.

/** Legacy `FeedEpisode.getOldEpisode`. */
export function feedEpisodeToOldJSON(episode: FeedEpisodeRow) {
  return {
    id: episode.id,
    title: episode.title,
    description: episode.description,
    enclosure: { url: episode.enclosureURL, size: episode.enclosureSize, type: episode.enclosureType },
    pubDate: episode.pubDate,
    link: episode.siteURL,
    author: episode.author,
    explicit: episode.explicit,
    duration: episode.duration,
    season: episode.season,
    episode: episode.episode,
    episodeType: episode.episodeType,
    fullPath: episode.filePath
  }
}

/** Legacy `Feed.toOldJSON`; `feedEpisodes` only when the feed was loaded with them. */
export function feedToOldJSON(feed: FeedRow & { feedEpisodes?: FeedEpisodeRow[] }) {
  return {
    id: feed.id,
    slug: feed.slug,
    userId: feed.userId,
    entityType: feed.entityType,
    entityId: feed.entityId,
    entityUpdatedAt: feed.entityUpdatedAt?.valueOf() || null,
    coverPath: feed.coverPath || null,
    meta: {
      title: feed.title,
      description: feed.description,
      author: feed.author,
      imageUrl: feed.imageURL,
      feedUrl: feed.feedURL,
      link: feed.siteURL,
      explicit: feed.explicit,
      type: feed.podcastType,
      language: feed.language,
      preventIndexing: feed.preventIndexing,
      ownerName: feed.ownerName,
      ownerEmail: feed.ownerEmail
    },
    serverAddress: feed.serverAddress,
    feedUrl: feed.feedURL,
    episodes: feed.feedEpisodes?.map(feedEpisodeToOldJSON) ?? [],
    createdAt: feed.createdAt.valueOf(),
    updatedAt: feed.updatedAt.valueOf()
  }
}

/** Legacy `Feed.toOldJSONMinified`. */
export function feedToOldJSONMinified(feed: FeedRow) {
  return {
    id: feed.id,
    entityType: feed.entityType,
    entityId: feed.entityId,
    feedUrl: feed.feedURL,
    meta: {
      title: feed.title,
      description: feed.description,
      preventIndexing: feed.preventIndexing,
      ownerName: feed.ownerName,
      ownerEmail: feed.ownerEmail
    }
  }
}
