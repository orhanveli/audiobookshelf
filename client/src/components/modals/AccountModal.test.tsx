import { screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw/http'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { qk } from '@/api/keys'
import type { Library } from '@/api/types/library'
import type { User } from '@/api/types/user'
import { toast } from '@/lib/toast'
import { useSession } from '@/stores/session'
import { useUiStore } from '@/stores/ui'
import { apiPath, server } from '@/test/msw'
import { renderWithProviders } from '@/test/render'
import { AccountModal } from './AccountModal'

const account = { id: 'u2', username: 'bob', email: 'b@x.org', type: 'user', isActive: true, hasOpenIDLink: true, permissions: { download: true, update: false, delete: false, upload: false, createEreader: false, accessAllLibraries: true, accessAllTags: true, accessExplicitContent: false, selectedTagsNotAccessible: false }, librariesAccessible: [], itemTagsSelected: [] } as unknown as User
const libraries = [
  { id: 'l1', name: 'Books' },
  { id: 'l2', name: 'Pods' }
] as unknown as Library[]

beforeEach(() => {
  server.use(http.get(apiPath('/api/tags'), () => HttpResponse.json({ tags: ['fantasy', 'scifi'] })))
})

function open(acct: User | null) {
  const onOpenChange = vi.fn()
  const result = renderWithProviders(<AccountModal open onOpenChange={onOpenChange} account={acct} />, { session: { user: { id: 'me', type: 'root', accessToken: 'tok' } as never } })
  result.queryClient.setQueryData(qk.libraries(), libraries)
  return { ...result, onOpenChange }
}

describe('AccountModal', () => {
  it('create: needs username and password, then POST /api/users with the permission defaults', async () => {
    let body: Record<string, unknown> | undefined
    server.use(http.post(apiPath('/api/users'), async ({ request }) => ((body = (await request.json()) as Record<string, unknown>), HttpResponse.json({ user: { id: 'n' } }))))
    const error = vi.spyOn(toast, 'error')
    const { user, onOpenChange } = open(null)
    await user.click(await screen.findByRole('button', { name: 'Submit' }))
    expect(error).toHaveBeenCalledWith('Enter a username')
    await user.type(screen.getByLabelText('Username'), '  alice ')
    await user.click(screen.getByRole('button', { name: 'Submit' }))
    expect(error).toHaveBeenLastCalledWith('Must have a password, only root user can have an empty password')
    await user.type(screen.getByLabelText('Password'), 'pw')
    await user.click(screen.getByRole('button', { name: 'Submit' }))
    await waitFor(() => expect(body).toBeDefined())
    expect(body).toMatchObject({ username: 'alice', password: 'pw', type: 'user', isActive: true, permissions: { download: true, update: false, delete: false, upload: false, accessAllLibraries: true, accessAllTags: true, accessExplicitContent: false, selectedTagsNotAccessible: false, createEreader: false }, librariesAccessible: [], itemTagsSelected: [] })
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
  })

  it('edit: PATCH /api/users/:id without an empty password; unticking all libraries preselects every library', async () => {
    let body: Record<string, unknown> | undefined
    server.use(http.patch(apiPath('/api/users/u2'), async ({ request }) => ((body = (await request.json()) as Record<string, unknown>), HttpResponse.json({ user: { id: 'u2', accessToken: 'x' } }))))
    const { user } = open(account)
    await user.click(await screen.findByRole('switch', { name: 'Can Access All Libraries' }))
    await user.click(screen.getByRole('button', { name: 'Submit' }))
    await waitFor(() => expect(body).toBeDefined())
    expect(body).not.toHaveProperty('password')
    expect(body).toMatchObject({ username: 'bob', permissions: { accessAllLibraries: false }, librariesAccessible: ['l1', 'l2'] })
  })

  it('changing the account type resets the permissions to that type', async () => {
    let body: Record<string, unknown> | undefined
    server.use(http.patch(apiPath('/api/users/u2'), async ({ request }) => ((body = (await request.json()) as Record<string, unknown>), HttpResponse.json({ user: { id: 'u2' } }))))
    const { user } = open(account)
    await user.click(await screen.findByRole('button', { name: /Account Type/ }))
    await user.click(await screen.findByRole('menuitem', { name: 'Admin' }))
    await user.click(screen.getByRole('button', { name: 'Submit' }))
    await waitFor(() => expect(body).toBeDefined())
    expect(body).toMatchObject({ type: 'admin', permissions: { download: true, update: true, delete: true, upload: true, accessExplicitContent: true, createEreader: true } })
  })

  it('updating the signed-in user stores the new access token', async () => {
    server.use(http.patch(apiPath('/api/users/u2'), () => HttpResponse.json({ user: { id: 'u2', accessToken: 'new' } })))
    const { user } = open(account)
    useSession.setState({ user: { id: 'u2', type: 'admin', accessToken: 'old' } as never })
    await user.click(await screen.findByRole('button', { name: 'Submit' }))
    await waitFor(() => expect(useSession.getState().accessToken).toBe('new'))
  })

  it('unlink OpenID confirms, then PATCH /api/users/:id/openid-unlink', async () => {
    let unlinked = false
    server.use(http.patch(apiPath('/api/users/u2/openid-unlink'), () => ((unlinked = true), HttpResponse.json({}))))
    const { user, onOpenChange } = open(account)
    await user.click(await screen.findByRole('button', { name: 'Unlink OpenID' }))
    expect(unlinked).toBe(false)
    useUiStore.getState().confirm?.callback(true)
    await waitFor(() => expect(unlinked).toBe(true))
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
  })

  it('tags: unticking all tags needs a selection; ticking them again clears it and the invert flag', async () => {
    let body: Record<string, unknown> | undefined
    server.use(http.patch(apiPath('/api/users/u2'), async ({ request }) => ((body = (await request.json()) as Record<string, unknown>), HttpResponse.json({ user: { id: 'u2' } }))))
    const error = vi.spyOn(toast, 'error')
    const { user } = open({ ...account, permissions: { ...account.permissions, accessAllTags: false, selectedTagsNotAccessible: true }, itemTagsSelected: ['scifi'] } as User)
    await user.click(await screen.findByRole('switch', { name: 'Can Access All Tags' }))
    await user.click(screen.getByRole('button', { name: 'Submit' }))
    await waitFor(() => expect(body).toBeDefined())
    expect(body).toMatchObject({ permissions: { accessAllTags: true, selectedTagsNotAccessible: false }, itemTagsSelected: [] })
    await user.click(screen.getByRole('switch', { name: 'Can Access All Tags' }))
    await user.click(screen.getByRole('button', { name: 'Submit' }))
    expect(error).toHaveBeenCalledWith('Must select at least one tag')
  })

  it('editing root shows no permission controls and sends no password', async () => {
    let body: Record<string, unknown> | undefined
    server.use(http.patch(apiPath('/api/users/r1'), async ({ request }) => ((body = (await request.json()) as Record<string, unknown>), HttpResponse.json({ user: { id: 'r1' } }))))
    const { user } = open({ ...account, id: 'r1', username: 'root', type: 'root' } as User)
    await screen.findByRole('button', { name: 'Submit' })
    expect(screen.queryByRole('switch', { name: 'Can Access All Libraries' })).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Password')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Submit' }))
    await waitFor(() => expect(body).toBeDefined())
    expect(body).not.toHaveProperty('password')
  })
})
