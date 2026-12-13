import { apiUrl } from '@/lib/http'
import type { PublicMediaItemShare } from './types/share'

// The share endpoints are public: plain `fetch`, so the user's token is never sent (the `share_session_id` cookie is).

/** Legacy share page `asyncData`: `GET /public/share/:slug[?t=<seconds>]` with a 10 s timeout; `null` when it fails. */
export async function fetchPublicShare(slug: string, t?: string): Promise<PublicMediaItemShare | null> {
  let endpoint = `/public/share/${slug}`
  if (t && !isNaN(Number(t))) endpoint += `?t=${t}`
  try {
    const res = await fetch(apiUrl(endpoint), { credentials: 'same-origin', signal: AbortSignal.timeout(10000) })
    if (!res.ok) throw new Error(`Request failed with status ${res.status}`)
    return (await res.json()) as PublicMediaItemShare
  } catch (error) {
    console.error('Failed', error)
    return null
  }
}

/** `PATCH /public/share/:slug/progress` (legacy `sendProgressSync`); failures are only logged. */
export function sendShareProgress(slug: string, currentTime: number): void {
  fetch(apiUrl(`/public/share/${slug}/progress`), { method: 'PATCH', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ currentTime }) })
    .then((res) => {
      if (!res.ok) throw new Error(`Request failed with status ${res.status}`)
    })
    .catch((error: unknown) => console.error('Failed to send progress sync', error))
}
