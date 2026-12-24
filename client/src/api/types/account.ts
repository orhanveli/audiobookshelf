/** `GET /api/me/sessions` row: one signed-in device (refresh-token session) of the current user. */
export interface AuthSession {
  id: string
  userAgent: string | null
  ipAddress: string | null
  createdAt: number | null
  updatedAt: number | null
  current: boolean
  deviceInfo: { model?: string | null; osName?: string | null; osVersion?: string | null; browserName?: string | null } | null
}

/** `GET /api/me/sessions?page=&itemsPerPage=`. */
export interface AuthSessionsPage {
  sessions?: AuthSession[]
  page?: number
  numPages?: number
}
