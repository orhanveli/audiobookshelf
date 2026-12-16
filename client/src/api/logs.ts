import { api } from '@/lib/http'
import type { ServerLogEntry } from '@/lib/socket-events'

/** `GET /api/logger-data`: today's log entries. */
export async function loadLoggerData(): Promise<ServerLogEntry[]> {
  return (await api.get<{ currentDailyLogs?: ServerLogEntry[] }>('/api/logger-data')).currentDailyLogs || []
}
