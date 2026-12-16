import type { SocketCase } from '../src/types'

export const socketCases: SocketCase[] = [
  {
    // NotificationManager.triggerNotification ends with SocketAuthority.adminEmitter('notifications_updated', settings): admins only.
    name: 'sockets: notifications_updated after a test event',
    clients: { admin: { as: 'admin' }, user: { as: 'user' } },
    steps: [
      { connect: 'admin' },
      { client: 'admin', waitFor: 'init' },
      { connect: 'user' },
      { client: 'user', waitFor: 'init' },
      { http: { method: 'PATCH', path: '/api/notifications', body: { appriseApiUrl: '{{stubOrigin}}/backups-notify/apprise' }, as: 'admin' } },
      { http: { method: 'GET', path: '/api/notifications/test', as: 'admin' } },
      { client: 'admin', waitFor: 'notifications_updated' }
    ],
    record: { admin: ['notifications_updated'], user: ['notifications_updated'] },
    mutates: true
  }
]
