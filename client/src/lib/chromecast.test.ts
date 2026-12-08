import { http, HttpResponse } from 'msw/http'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installFakeCast } from '@/players/testing/fake-cast'
import { useLibraryStore } from '@/stores/library'
import { usePlayerStore } from '@/stores/player'
import { apiPath, server } from '@/test/msw'
import { CAST_SDK_URL, getRemotePlayer, loadChromecast, onCastSessionActive } from './chromecast'

let cast: ReturnType<typeof installFakeCast>
beforeEach(() => (cast = installFakeCast()))
afterEach(() => cast.uninstall())

describe('loadChromecast', () => {
  it('adds the SDK script once and initializes on availability', async () => {
    loadChromecast()
    loadChromecast()
    const scripts = document.head.querySelectorAll(`script[src="${CAST_SDK_URL}"]`)
    expect(scripts).toHaveLength(1)
    expect(CAST_SDK_URL).toBe('https://www.gstatic.com/cv/js/sender/v1/cast_sender.js?loadCastFramework=1')
    expect(usePlayerStore.getState().chromecastInitialized).toBe(false)

    window.__onGCastApiAvailable!(true)
    expect(cast.context.setOptions).toHaveBeenCalledWith({ receiverApplicationId: 'FD1F76C5', autoJoinPolicy: 'origin_scoped' })
    expect(usePlayerStore.getState().chromecastInitialized).toBe(true)
    expect(getRemotePlayer()).toEqual({ player: cast.player, controller: cast.controller })
  })

  it('on session start sets casting, sends the covers and reports the session active after 500 ms', async () => {
    useLibraryStore.setState({ currentLibraryId: 'lib1' })
    const requested: string[] = []
    server.use(
      http.get(apiPath('/api/libraries/lib1/items'), ({ request }) => {
        requested.push(new URL(request.url).search)
        return HttpResponse.json({
          results: [
            { id: 'a', updatedAt: 5, media: { coverPath: '/a.jpg' } },
            { id: 'b', updatedAt: 6, media: { coverPath: null } }
          ]
        })
      })
    )
    loadChromecast()
    window.__onGCastApiAvailable!(true)
    const active = vi.fn()
    const off = onCastSessionActive(active)
    vi.useFakeTimers({ toFake: ['setTimeout'] })

    cast.fireSessionState('SESSION_STARTED')
    expect(usePlayerStore.getState().isCasting).toBe(true)
    expect(active).not.toHaveBeenCalled()
    vi.advanceTimersByTime(500)
    expect(active).toHaveBeenCalledWith(true)
    vi.useRealTimers()

    await vi.waitFor(() => expect(cast.session.sendMessage).toHaveBeenCalled())
    expect(requested).toEqual(['?limit=40&minified=1'])
    expect(cast.session.sendMessage).toHaveBeenCalledWith('urn:x-cast:com.audiobookshelf.cast', { covers: [`${window.location.origin}${apiPath('/api/items/a/cover?ts=5')}`] })

    active.mockClear()
    cast.fireSessionState('SESSION_ENDED')
    expect(usePlayerStore.getState().isCasting).toBe(false)
    expect(active).toHaveBeenCalledWith(false)
    off()
  })

  it('on session resume reports active without setting casting, like legacy', () => {
    loadChromecast()
    window.__onGCastApiAvailable!(true)
    const active = vi.fn()
    onCastSessionActive(active)
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    cast.fireSessionState('SESSION_RESUMED')
    vi.advanceTimersByTime(500)
    vi.useRealTimers()
    expect(active).toHaveBeenCalledWith(true)
    expect(usePlayerStore.getState().isCasting).toBe(false)
  })
})
