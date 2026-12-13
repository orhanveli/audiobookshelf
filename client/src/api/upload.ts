import { ApiError, apiUrl, refreshAccessToken } from '@/lib/http'
import { session } from '@/stores/session'

function send(path: string, form: FormData, token: string | null, onProgress: (loaded: number, total: number) => void): Promise<XMLHttpRequest> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', apiUrl(path))
    if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`)
    // Legacy axios `onUploadProgress`, reported only when the total is known.
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(e.loaded, e.total)
    }
    xhr.onload = () => resolve(xhr)
    xhr.onerror = () => reject(new Error('Network Error'))
    xhr.send(form)
  })
}

function body(xhr: XMLHttpRequest): unknown {
  const text = xhr.responseText
  if (!text) return null
  return xhr.getResponseHeader('content-type')?.includes('json') ? JSON.parse(text) : text
}

function result(xhr: XMLHttpRequest): unknown {
  if (xhr.status >= 200 && xhr.status < 300) return body(xhr)
  throw new ApiError(new Response(null, { status: xhr.status }), body(xhr))
}

/**
 * `fetch` cannot report upload progress, so uploads go through `XMLHttpRequest` with the same `Authorization` header as
 * `apiFetch`; a 401 refreshes the token once (`refreshAccessToken`) and retries once.
 */
export async function uploadWithProgress(path: string, form: FormData, onProgress: (loaded: number, total: number) => void): Promise<unknown> {
  const xhr = await send(path, form, session.getState().accessToken, onProgress)
  if (xhr.status !== 401) return result(xhr)
  const token = await refreshAccessToken()
  return result(await send(path, form, token, onProgress))
}
