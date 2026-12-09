import { http, HttpResponse } from 'msw/http'
import { expect, test, vi } from 'vitest'
import { CLIENT_VERSION } from '@/config'
import { server } from '@/test/msw'
import { checkForUpdate } from './version-check'

const release = (tag: string) => ({ tag_name: tag, published_at: '2026-01-01T00:00:00Z', body: '' })

test('a check within 5 minutes uses the saved version data instead of asking GitHub again', async () => {
  const github = vi.fn(() => HttpResponse.json([release('v9.0.0'), release(`v${CLIENT_VERSION}`)]))
  server.use(http.get('https://api.github.com/repos/advplyr/audiobookshelf/releases', github))

  await expect(checkForUpdate()).resolves.toBe(true)
  expect(github).toHaveBeenCalledTimes(1)
  expect(JSON.parse(localStorage.getItem('versionData') ?? '{}')).toMatchObject({ currentVersion: CLIENT_VERSION })

  await expect(checkForUpdate()).resolves.toBeNull()
  expect(github).toHaveBeenCalledTimes(1)
})

test('saved data for another client version is checked again', async () => {
  const github = vi.fn(() => HttpResponse.json([release(`v${CLIENT_VERSION}`)]))
  server.use(http.get('https://api.github.com/repos/advplyr/audiobookshelf/releases', github))
  localStorage.setItem('lastVerCheck', String(Date.now()))
  localStorage.setItem('versionData', JSON.stringify({ currentVersion: '0.0.1', releasesToShow: [] }))

  await checkForUpdate()
  expect(github).toHaveBeenCalledTimes(1)
})
