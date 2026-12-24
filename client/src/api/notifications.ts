import { api } from '@/lib/http'
import type { NotificationData, NotificationForm, NotificationSettings } from './types/config-b'

export const loadNotifications = () => api.get<{ data: NotificationData; settings: NotificationSettings }>('/api/notifications')
export const updateNotificationSettings = (body: { appriseApiUrl: string | null; maxNotificationQueue: number; maxFailedAttempts: number }) => api.patch('/api/notifications', body)
export const createNotification = (body: NotificationForm) => api.post<NotificationSettings>('/api/notifications', body)
/** Partial bodies as legacy: the card sends `{ id, enabled: true }`, the modal the whole form. */
export const updateNotification = (id: string, body: Partial<NotificationForm>) => api.patch<NotificationSettings>(`/api/notifications/${id}`, body)
export const deleteNotification = (id: string) => api.delete<NotificationSettings>(`/api/notifications/${id}`)
export const testNotification = (id: string) => api.get(`/api/notifications/${id}/test`)
export const fireTestEvent = (fail: boolean) => api.get(`/api/notifications/test?fail=${fail ? 1 : 0}`)
