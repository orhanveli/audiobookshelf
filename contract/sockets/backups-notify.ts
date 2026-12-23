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
  },
  {
    // BackupManager.requestApplyBackup ends with SocketAuthority.emitter('backup_applied'): every client, which makes browsers refresh.
    name: 'sockets: backup_applied reaches every client',
    clients: { admin: { as: 'admin' }, user: { as: 'user' } },
    setup: [{ method: 'POST', path: '/api/backups', as: 'admin' }],
    steps: [
      { connect: 'admin' },
      { client: 'admin', waitFor: 'init' },
      { connect: 'user' },
      { client: 'user', waitFor: 'init' },
      { http: { method: 'GET', path: '/api/backups/{{setup.0.backups.0.id}}/apply', as: 'admin' } },
      { client: 'admin', waitFor: 'backup_applied' },
      { client: 'user', waitFor: 'backup_applied' }
    ],
    record: { admin: ['backup_applied'], user: ['backup_applied'] },
    mutates: true
  }
]
