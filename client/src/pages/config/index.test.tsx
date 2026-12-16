import { screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw/http'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ServerSettings } from '@/api/types/server-settings'
import type { User } from '@/api/types/user'
import { setLanguageCode } from '@/lib/i18n'
import { toast } from '@/lib/toast'
import { useUiStore } from '@/stores/ui'
import { apiPath, server } from '@/test/msw'
import { renderWithProviders } from '@/test/render'
import { Page } from './index'

const serverSettings = {
  id: 'server-settings',
  scannerParseSubtitle: false,
  scannerFindCovers: false,
  scannerCoverProvider: 'google',
  scannerPreferMatchedMetadata: false,
  scannerDisableWatcher: false,
  storeCoverWithItem: false,
  storeMetadataWithItem: false,
  sortingIgnorePrefix: true,
  sortingPrefixes: ['the'],
  chromecastEnabled: false,
  allowIframe: false,
  homeBookshelfView: 0,
  bookshelfView: 0,
  dateFormat: 'MM/dd/yyyy',
  timeFormat: 'HH:mm',
  language: 'en-us',
  allowedOrigins: []
} as unknown as ServerSettings
const admin = { id: 'u1', type: 'root', permissions: {} } as unknown as User

function mockProviders() {
  server.use(http.get(apiPath('/api/search/providers'), () => HttpResponse.json({ providers: { booksCovers: [{ text: 'Google Books', value: 'google' }] } })))
}

function patches() {
  const bodies: unknown[] = []
  server.use(
    http.patch(apiPath('/api/settings'), async ({ request }) => {
      const body = (await request.json()) as Partial<ServerSettings>
      bodies.push(body)
      return HttpResponse.json({ success: true, serverSettings: { ...serverSettings, ...body } })
    })
  )
  return bodies
}

beforeEach(() => mockProviders())

describe('config/index', () => {
  it('each toggle sends the single changed key', async () => {
    const bodies = patches()
    const { user } = renderWithProviders(<Page />, { session: { user: admin, serverSettings } })
    await user.click(await screen.findByRole('switch', { name: 'Store covers with item' }))
    await waitFor(() => expect(bodies).toEqual([{ storeCoverWithItem: true }]))
    await user.click(screen.getByRole('switch', { name: 'Automatically watch libraries for changes' }))
    await waitFor(() => expect(bodies[1]).toEqual({ scannerDisableWatcher: true }))
  })

  it('a help tooltip renders the <br> of its i18n text as a line break (legacy innerHTML, P4-R45)', async () => {
    const { user } = renderWithProviders(<Page />, { session: { user: admin, serverSettings } })
    await user.hover(await screen.findByText('Find covers'))
    const tip = await screen.findByRole('tooltip')
    expect(tip.textContent).not.toContain('<br>')
    expect(tip.querySelector('br')).not.toBeNull()
  })

  it('the date, time and language dropdowns send their value', async () => {
    const bodies = patches()
    const { user } = renderWithProviders(<Page />, { session: { user: admin, serverSettings } })
    for (const [label, option] of [
      ['Date Format', 'DD/MM/YYYY'],
      ['Time Format', /am\/pm/],
      ['Default Server Language', /Deutsch|German/]
    ] as const) {
      await user.click(await screen.findByRole('button', { name: new RegExp(label) }))
      await user.click((await screen.findAllByRole('menuitem', { name: option }))[0])
    }
    await waitFor(() => expect(bodies.length).toBe(3))
    expect(Object.keys(bodies[0] as object)).toEqual(['dateFormat'])
    expect(Object.keys(bodies[1] as object)).toEqual(['timeFormat'])
    expect(Object.keys(bodies[2] as object)).toEqual(['language'])
    await setLanguageCode('en-us') // the UI language is global state
  })

  it('shows the error toast and keeps the old value when the update fails', async () => {
    server.use(http.patch(apiPath('/api/settings'), () => HttpResponse.text('nope', { status: 500 })))
    const error = vi.spyOn(toast, 'error')
    const { user } = renderWithProviders(<Page />, { session: { user: admin, serverSettings } })
    await user.click(await screen.findByRole('switch', { name: 'Store covers with item' }))
    await waitFor(() => expect(error).toHaveBeenCalledWith('nope'))
    expect(screen.getByRole('switch', { name: 'Store covers with item' })).not.toBeChecked()
  })

  it('sorting prefixes save with PATCH /api/sorting-prefixes', async () => {
    let body: unknown
    server.use(
      http.patch(apiPath('/api/sorting-prefixes'), async ({ request }) => {
        body = await request.json()
        return HttpResponse.json({ rowsUpdated: 3, serverSettings: { ...serverSettings, sortingPrefixes: ['the', 'a'] } })
      })
    )
    const success = vi.spyOn(toast, 'success')
    const { user } = renderWithProviders(<Page />, { session: { user: admin, serverSettings } })
    const input = (await screen.findAllByRole('textbox'))[0]
    await user.type(input, 'A{Enter}')
    await user.click(await screen.findByRole('button', { name: 'Save' }))
    await waitFor(() => expect(body).toEqual({ sortingPrefixes: ['the', 'a'] }))
    expect(success).toHaveBeenCalledWith('Sorting prefixes updated (3 items)')
  })

  it('purge cache asks first, then posts', async () => {
    let purged = 0
    server.use(http.post(apiPath('/api/cache/purge'), () => (purged++, HttpResponse.json({}))))
    const { user } = renderWithProviders(<Page />, { session: { user: admin, serverSettings } })
    await user.click(await screen.findByRole('button', { name: 'Purge All Cache' }))
    expect(purged).toBe(0)
    await user.click(await screen.findByRole('button', { name: 'Yes' }))
    await waitFor(() => expect(purged).toBe(1))
  })

  it('purge items cache goes through the confirm prompt', async () => {
    let purged = 0
    server.use(http.post(apiPath('/api/cache/items/purge'), () => (purged++, HttpResponse.json({}))))
    const { user } = renderWithProviders(<Page />, { session: { user: admin, serverSettings } })
    await user.click(await screen.findByRole('button', { name: 'Purge Items Cache' }))
    const confirm = useUiStore.getState().confirm
    expect(confirm?.type).toBe('yesNo')
    confirm?.callback(true)
    await waitFor(() => expect(purged).toBe(1))
  })

  it('invalid CORS origins are rejected with a toast and valid ones are saved', async () => {
    const bodies = patches()
    const error = vi.spyOn(toast, 'error')
    const { user } = renderWithProviders(<Page />, { session: { user: admin, serverSettings } })
    const inputs = await screen.findAllByRole('textbox')
    await user.type(inputs[inputs.length - 1], 'not a url{Enter}')
    await waitFor(() => expect(error).toHaveBeenCalledWith('One or more URLs are invalid'))
    await waitFor(() => expect(bodies).toContainEqual({ allowedOrigins: [] }))
  })
})
