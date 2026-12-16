import { screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw/http'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ApiKey } from '@/api/types/config'
import { apiKeyKeys } from '@/api/api-keys'
import { toast } from '@/lib/toast'
import { useUiStore } from '@/stores/ui'
import { apiPath, server } from '@/test/msw'
import { renderWithProviders } from '@/test/render'
import { Page } from './index'

const key = (id: string, name: string, extra: object = {}) => ({ id, name, isActive: true, userId: 'u1', user: { id: 'u1', username: 'bob', type: 'user' }, expiresAt: null, createdAt: 1000, ...extra }) as unknown as ApiKey

function setup(keys: ApiKey[] = [key('k1', 'CI key')]) {
  server.use(
    http.get(apiPath('/api/api-keys'), () => HttpResponse.json({ apiKeys: keys })),
    http.get(apiPath('/api/users'), () => HttpResponse.json({ users: [{ id: 'u1', username: 'bob', type: 'user', createdAt: 1 }] }))
  )
  return renderWithProviders(<Page />, { session: { user: { id: 'me', type: 'root', permissions: {} } as never, serverSettings: { dateFormat: 'MM/dd/yyyy', timeFormat: 'HH:mm' } as never } })
}

describe('config/api-keys', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('lists keys; an expired one says Expired', async () => {
    setup([key('k1', 'CI key'), key('k2', 'Old key', { expiresAt: '2020-01-01T00:00:00.000Z' })])
    expect(await screen.findByText('CI key')).toBeInTheDocument()
    expect(screen.getByText('Never')).toBeInTheDocument()
    expect(screen.getByText('Expired')).toBeInTheDocument()
  })

  it('create: POST /api/api-keys, then the secret is shown once with a copy button and is gone after closing', async () => {
    let body: unknown
    server.use(http.post(apiPath('/api/api-keys'), async ({ request }) => ((body = await request.json()), HttpResponse.json({ apiKey: { ...key('k9', 'New key'), apiKey: 'sk-secret-value' } }))))
    const spies = (['log', 'error', 'warn', 'info'] as const).map((m) => vi.spyOn(console, m))
    const { user, queryClient } = setup()
    const writeText = vi.fn().mockRejectedValue(new Error('denied'))
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } })
    await screen.findByText('CI key')
    const add = screen.getByRole('button', { name: 'Add API Key' })
    await waitFor(() => expect(add).toBeEnabled())
    await user.click(add)
    await user.type(await screen.findByLabelText('Name'), 'New key')
    await user.type(screen.getByLabelText('Expires in (seconds)'), '3600')
    await user.click(screen.getByRole('button', { name: /Act on behalf of user/ }))
    await user.click(await screen.findByRole('menuitem', { name: /bob/ }))
    await user.click(screen.getByRole('button', { name: 'Submit' }))
    await waitFor(() => expect(body).toBeDefined())
    expect(body).toEqual({ name: 'New key', isActive: true, userId: 'u1', expiresIn: 3600 })
    expect(await screen.findByDisplayValue('sk-secret-value')).toHaveAttribute('readonly')
    // A failed copy must not log the secret.
    await user.click(screen.getByText('content_copy'))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('sk-secret-value'))
    expect(JSON.stringify(spies.map((x) => x.mock.calls))).not.toContain('sk-secret-value')
    await user.click(screen.getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(screen.queryByDisplayValue('sk-secret-value')).not.toBeInTheDocument())
    // The list cache carries the new key without its secret.
    expect(await screen.findByText('New key')).toBeInTheDocument()
    expect(JSON.stringify(queryClient.getQueryData(apiKeyKeys.list()))).not.toContain('sk-secret-value')
  })

  it('edit sends only isActive and userId; nothing changed shows an info toast', async () => {
    let body: unknown
    server.use(http.patch(apiPath('/api/api-keys/k1'), async ({ request }) => ((body = await request.json()), HttpResponse.json({ apiKey: key('k1', 'CI key', { isActive: false }) }))))
    const info = vi.spyOn(toast, 'info')
    const { user } = setup()
    await user.click(await screen.findByRole('button', { name: 'Edit' }))
    await user.click(await screen.findByRole('button', { name: 'Submit' }))
    expect(info).toHaveBeenCalledWith('No updates necessary')
    await user.click(await screen.findByRole('button', { name: 'Edit' }))
    await user.click(await screen.findByRole('switch'))
    await user.click(screen.getByRole('button', { name: 'Submit' }))
    await waitFor(() => expect(body).toEqual({ isActive: false, userId: 'u1' }))
  })

  it('delete confirms, then DELETE /api/api-keys/:id and drops the row', async () => {
    let deleted = ''
    server.use(http.delete(apiPath('/api/api-keys/k1'), () => ((deleted = 'k1'), HttpResponse.json({}))))
    const { user } = setup()
    const row = (await screen.findByText('CI key')).closest('tr') as HTMLElement
    await user.click(within(row).getByRole('button', { name: 'Delete' }))
    useUiStore.getState().confirm?.callback(true)
    await waitFor(() => expect(deleted).toBe('k1'))
    await waitFor(() => expect(screen.queryByText('CI key')).not.toBeInTheDocument())
  })
})
