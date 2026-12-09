import { api } from '@/lib/http'
import type { UserWithSession } from './types/config'
import type { EmailSettings, EReaderDevice } from './types/config-b'

export const loadEmailSettings = () => api.get<{ settings: EmailSettings }>('/api/emails/settings')
export const updateEmailSettings = (body: Pick<EmailSettings, 'host' | 'port' | 'secure' | 'rejectUnauthorized' | 'user' | 'pass' | 'testAddress' | 'fromAddress'>) => api.patch<{ settings: EmailSettings }>('/api/emails/settings', body)
export const sendTestEmail = () => api.post('/api/emails/test')
/** Legacy sends the whole device list on every add, edit and delete. */
export const saveEReaderDevices = (ereaderDevices: EReaderDevice[]) => api.post<{ ereaderDevices?: EReaderDevice[] }>('/api/emails/ereader-devices', { ereaderDevices })

/** `GET /api/users`, oldest first; loaded only when a device is limited to specific users (legacy `loadUsers`). */
export async function loadUsers(): Promise<UserWithSession[]> {
  return [...(await api.get<{ users: UserWithSession[] }>('/api/users')).users].sort((a, b) => a.createdAt - b.createdAt)
}
