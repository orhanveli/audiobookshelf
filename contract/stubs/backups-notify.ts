// The Apprise API that NotificationManager posts to (`appriseApiUrl`): one that accepts every notification, one that fails.
export const routes = {
  'POST /backups-notify/apprise': () => Response.json({}),
  'POST /backups-notify/apprise-fail': () => new Response('Apprise failed', { status: 500 })
}
