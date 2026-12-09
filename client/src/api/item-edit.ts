import { useEffect, useState } from 'react'
import { api } from '@/lib/http'
import type { LibraryItem } from './types/library-item'
import type { CheckNewEpisodesResult, MatchResult, MediaUpdateResult, QuickMatchResult, RescanResult } from './types/item-edit'

/** The item edit modal's server calls (legacy `modals/item/**`). Item ids come from the server; user text is encoded. */

/** `GET /api/items/:id?expanded=1` (legacy `fetchFull`, `goPrevBook`, `goNextBook`). */
export function fetchExpandedItem(id: string): Promise<LibraryItem> {
  return api.get<LibraryItem>(`/api/items/${id}`, { query: { expanded: 1 } })
}

/** `PATCH /api/items/:id/media`. */
export function updateItemMedia(id: string, payload: object): Promise<MediaUpdateResult> {
  return api.patch<MediaUpdateResult>(`/api/items/${id}/media`, payload)
}

/** `POST /api/items/:id/match` (Details tab quick match). */
export function quickMatchItem(id: string, options: { provider: string; title: string | null; author: string | null }): Promise<QuickMatchResult> {
  return api.post<QuickMatchResult>(`/api/items/${id}/match`, options)
}

/** `POST /api/items/:id/scan` (Details tab re-scan). */
export function rescanItem(id: string): Promise<RescanResult> {
  return api.post<RescanResult>(`/api/items/${id}/scan`)
}

/** `POST /api/items/:id/cover` with `{ url }`. */
export function setCoverFromUrl(id: string, url: string): Promise<unknown> {
  return api.post(`/api/items/${id}/cover`, { url })
}

/** `POST /api/items/:id/cover` with a `cover` file (multipart). */
export function uploadCover(id: string, file: File): Promise<{ error?: string } | null> {
  const form = new FormData()
  form.set('cover', file)
  return api.post<{ error?: string } | null>(`/api/items/${id}/cover`, form)
}

/** `PATCH /api/items/:id/cover` with a local image file's path. */
export function setLocalCover(id: string, path: string): Promise<unknown> {
  return api.patch(`/api/items/${id}/cover`, { cover: path })
}

/** `DELETE /api/items/:id/cover`. */
export function removeCover(id: string): Promise<unknown> {
  return api.delete(`/api/items/${id}/cover`)
}

/** Legacy `Match.vue` `getSearchQuery`: the query string, in its order and encoding. */
export function matchSearchQuery(o: { isPodcast: boolean; provider: string; title: string; author: string | null; libraryItemId: string | null }): string {
  if (o.isPodcast) return `term=${encodeURIComponent(o.title)}`
  let query = `provider=${encodeURIComponent(o.provider)}&fallbackTitleOnly=1&title=${encodeURIComponent(o.title)}`
  if (o.author) query += `&author=${encodeURIComponent(o.author)}`
  if (o.libraryItemId) query += `&id=${encodeURIComponent(o.libraryItemId)}`
  return query
}

/** `GET /api/search/<books|podcast>?<query>` with legacy's 20 s timeout. */
export function searchMatches(isPodcast: boolean, query: string): Promise<MatchResult[] | null> {
  return api.get<MatchResult[] | null>(`/api/search/${isPodcast ? 'podcast' : 'books'}?${query}`, { timeoutMs: 20000 })
}

/** `GET /api/podcasts/:id/checknew?limit=<n>`. */
export function checkNewEpisodes(id: string, limit: string | number): Promise<CheckNewEpisodesResult> {
  return api.get<CheckNewEpisodesResult>(`/api/podcasts/${id}/checknew`, { query: { limit } })
}

/** `POST /api/tools/item/:id/embed-metadata` (Tools tab quick embed). */
export function quickEmbedMetadata(id: string): Promise<unknown> {
  return api.post(`/api/tools/item/${id}/embed-metadata`)
}

/**
 * Loads `path` with the Authorization header into an object URL, revoked on change and unmount (P4-R18: no token in
 * image URLs; legacy put `?token=` on `/api/items/:id/file/:ino`). `null` until loaded, or when `path` is `null`.
 */
export function useAuthedObjectUrl(path: string | null): string | null {
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    if (!path) return
    let objectUrl: string | null = null
    let cancelled = false
    api
      .get<Blob>(path, { responseType: 'blob' })
      .then((blob) => {
        if (cancelled) return
        objectUrl = URL.createObjectURL(blob)
        setUrl(objectUrl)
      })
      .catch((error) => console.error('Failed to load image', error))
    return () => {
      cancelled = true
      if (objectUrl) URL.revokeObjectURL(objectUrl)
      setUrl(null)
    }
  }, [path])
  return url
}
