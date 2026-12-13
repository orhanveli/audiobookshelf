import { api } from '@/lib/http'
import type { RssFeedFull } from './types/config-b'

/** `GET /api/feeds`, each feed's episodes sorted by pubDate (oldest first, undated last) as legacy `rss-feeds.vue`. */
export async function loadFeeds(): Promise<RssFeedFull[]> {
  const data = await api.get<{ feeds: RssFeedFull[] }>('/api/feeds')
  return data.feeds.map((feed) => ({
    ...feed,
    episodes: [...feed.episodes].sort((a, b) => {
      if (!a.pubDate) return 1
      if (!b.pubDate) return -1
      return new Date(a.pubDate).getTime() - new Date(b.pubDate).getTime()
    })
  }))
}

/** `POST /api/feeds/:id/close`. */
export function closeFeed(id: string): Promise<unknown> {
  return api.post(`/api/feeds/${id}/close`)
}
