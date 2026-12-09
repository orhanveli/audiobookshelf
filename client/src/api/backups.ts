import { api, apiUrl } from '@/lib/http'
import { session } from '@/stores/session'
import type { BackupsResponse } from './types/config-b'

export const loadBackups = () => api.get<BackupsResponse>('/api/backups')
export const createBackup = () => api.post<BackupsResponse>('/api/backups')
export const deleteBackup = (id: string) => api.delete<BackupsResponse>(`/api/backups/${id}`)
/** Legacy method: `GET`. */
export const applyBackup = (id: string) => api.get(`/api/backups/${id}/apply`)
export const saveBackupPath = (path: string) => api.patch('/api/backups/path', { path })

export function uploadBackup(file: File): Promise<BackupsResponse> {
  const form = new FormData()
  form.set('file', file)
  return api.post<BackupsResponse>('/api/backups/upload', form)
}

/** Credential-in-URL exception (PORTING.md Task 13): a plain link download, so the token rides in `?token=` like legacy. */
export function backupDownloadUrl(id: string): string {
  return apiUrl(`/api/backups/${id}/download?token=${session.getState().accessToken}`)
}
