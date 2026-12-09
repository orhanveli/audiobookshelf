import { api } from '@/lib/http'
import type { MyListeningStats, ServerYearStats, YearStats } from './types/config-b'

export const loadMyListeningStats = () => api.get<MyListeningStats>('/api/me/listening-stats')
export const loadMyYearStats = (year: number) => api.get<YearStats>(`/api/me/stats/year/${year}`)
export const loadServerYearStats = (year: number) => api.get<ServerYearStats>(`/api/stats/year/${year}`)
