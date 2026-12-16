import { describe, expect, test } from 'vitest'
import type { ServerSettings } from '@/api/types/server-settings'
import type { AuthResponse, MediaProgress, User } from '@/api/types/user'
import { useLanguage } from '@/lib/i18n'
import { useLibraryStore } from './library'
import { useSession } from './session'
import { useUserSettings } from './user-settings'

function authResponse(overrides: Partial<User> = {}, language = 'de'): AuthResponse {
  return {
    user: { id: 'u1', username: 'root', type: 'root', mediaProgress: [], accessToken: 'acc1', ...overrides } as User,
    userDefaultLibraryId: 'lib1',
    serverSettings: { id: 'server-settings', language } as ServerSettings,
    ereaderDevices: [{ name: 'Kindle', email: 'k@example.com', availabilityOption: 'adminOrUp' }],
    Source: 'docker'
  }
}

describe('applyAuthResponse', () => {
  test('sets user, token, server settings, source, devices, current library and the server language', async () => {
    localStorage.setItem('userSettings', JSON.stringify({ orderBy: 'media.duration' }))
    useSession.getState().applyAuthResponse(authResponse())

    const s = useSession.getState()
    expect(s.user?.username).toBe('root')
    expect(s.accessToken).toBe('acc1')
    expect(localStorage.getItem('token')).toBe('acc1')
    expect(s.serverSettings?.language).toBe('de')
    expect(s.source).toBe('docker')
    expect(s.ereaderDevices).toHaveLength(1)
    expect(useLibraryStore.getState().currentLibraryId).toBe('lib1')
    expect(useUserSettings.getState().settings.orderBy).toBe('media.duration')
    await expect.poll(() => useLanguage.getState().current).toBe('de')
  })

  test('an authorize payload (no accessToken) keeps the stored token', () => {
    useSession.getState().setAccessToken('stored')
    useSession.getState().applyAuthResponse(authResponse({ accessToken: undefined }, 'en-us'))
    expect(useSession.getState().accessToken).toBe('stored')
    expect(useLanguage.getState().current).toBe('en-us')
  })
})

test('updateMediaProgress replaces, appends and removes by id', () => {
  const p = (id: string, currentTime: number) => ({ id, libraryItemId: 'li', currentTime }) as MediaProgress
  useSession.getState().setUser({ id: 'u1', mediaProgress: [p('a', 1)] } as unknown as User)
  useSession.getState().updateMediaProgress('a', p('a', 2))
  useSession.getState().updateMediaProgress('b', p('b', 3))
  expect(useSession.getState().user?.mediaProgress.map((m) => [m.id, m.currentTime])).toEqual([
    ['a', 2],
    ['b', 3]
  ])
  useSession.getState().updateMediaProgress('a', null)
  expect(useSession.getState().user?.mediaProgress.map((m) => m.id)).toEqual(['b'])
})
