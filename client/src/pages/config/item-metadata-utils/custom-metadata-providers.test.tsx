import { screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw/http'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { qk } from '@/api/keys'
import { toast } from '@/lib/toast'
import { useUiStore } from '@/stores/ui'
import { apiPath, server } from '@/test/msw'
import { renderWithProviders } from '@/test/render'
import { Page } from './custom-metadata-providers'

const provider = { id: 'p1', name: 'My provider', url: 'https://example.test', mediaType: 'book', authHeaderValue: 'secret-header' }

function setup(providers = [provider]) {
  server.use(http.get(apiPath('/api/custom-metadata-providers'), () => HttpResponse.json({ providers })))
  return renderWithProviders(<Page />, { session: { user: { id: 'me', type: 'root', permissions: {} } as never } })
}

describe('config/item-metadata-utils/custom-metadata-providers', () => {
  afterEach(() => vi.restoreAllMocks())

  it('lists providers; empty list shows the no-providers message', async () => {
    setup()
    expect(await screen.findByText('My provider')).toBeInTheDocument()
    expect(screen.getByText('https://example.test')).toBeInTheDocument()
  })

  it('shows the empty message', async () => {
    setup([])
    await waitFor(() => expect(screen.getByText('No custom metadata providers')).toBeInTheDocument())
  })

  it('add: name and URL required, POST with legacy body, row added, providers invalidated', async () => {
    let body: unknown
    server.use(http.post(apiPath('/api/custom-metadata-providers'), async ({ request }) => ((body = await request.json()), HttpResponse.json({ provider: { ...provider, id: 'p2', name: 'New one' } }))))
    const error = vi.spyOn(toast, 'error')
    const { user, queryClient } = setup()
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
    await screen.findByText('My provider')
    await user.click(screen.getByRole('button', { name: 'Add' }))
    const dialog = await screen.findByRole('dialog')
    await user.click(screen.getAllByRole('button', { name: 'Add' }).at(-1) as HTMLElement)
    expect(error).toHaveBeenCalledWith('Name and Url required')
    const inputs = dialog.querySelectorAll('input')
    await user.type(inputs[0], ' New one ')
    await user.type(inputs[2], 'https://new.test')
    await user.type(inputs[3], 'abc')
    await user.click(screen.getAllByRole('button', { name: 'Add' }).at(-1) as HTMLElement)
    await waitFor(() => expect(body).toEqual({ name: 'New one', url: 'https://new.test', mediaType: 'book', authHeaderValue: 'abc' }))
    expect(await screen.findByText('New one')).toBeInTheDocument()
    expect(invalidate).toHaveBeenCalledWith({ queryKey: qk.searchProviders() })
  })

  it('delete: yesNo confirm, DELETE /api/custom-metadata-providers/:id, row removed, providers invalidated', async () => {
    let deleted = ''
    server.use(http.delete(apiPath('/api/custom-metadata-providers/:id'), ({ params }) => ((deleted = String(params.id)), HttpResponse.json({}))))
    const { user, queryClient } = setup()
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
    await user.click(await screen.findByRole('button', { name: 'Delete' }))
    const confirm = useUiStore.getState().confirm
    expect(confirm?.type).toBe('yesNo')
    expect(confirm?.message).toContain('My provider')
    confirm?.callback(true)
    await waitFor(() => expect(deleted).toBe('p1'))
    await waitFor(() => expect(screen.queryByText('My provider')).not.toBeInTheDocument())
    expect(invalidate).toHaveBeenCalledWith({ queryKey: qk.searchProviders() })
  })
})
