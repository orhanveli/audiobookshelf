import { screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw/http'
import { describe, expect, it, vi } from 'vitest'
import type { User } from '@/api/types/user'
import { toast } from '@/lib/toast'
import { usePresence } from '@/stores/presence'
import { useUiStore } from '@/stores/ui'
import { apiPath, server } from '@/test/msw'
import { renderWithProviders } from '@/test/render'
import { UsersTable } from './UsersTable'

const mk = (id: string, username: string, type: string, createdAt: number, extra: object = {}) => ({ id, username, type, createdAt, isActive: true, lastSeen: null, permissions: {}, ...extra }) as unknown as User
const users = [mk('u2', 'bob', 'user', 2000, { latestSession: { displayTitle: 'Old Book', deviceInfo: { manufacturer: 'Acme', model: 'Phone' } } }), mk('u1', 'root', 'root', 1000)]
const me = mk('u1', 'root', 'root', 1000)

function setup(onEdit = vi.fn(), viewer: User = me) {
  server.use(http.get(apiPath('/api/users'), ({ request }) => (new URL(request.url).searchParams.get('include') === 'latestSession' ? HttpResponse.json({ users }) : HttpResponse.json({ users: [] }))))
  return { ...renderWithProviders(<UsersTable onEdit={onEdit} onNumUsers={() => {}} />, { session: { user: viewer, serverSettings: { dateFormat: 'MM/dd/yyyy', timeFormat: 'HH:mm' } as never } }), onEdit }
}

describe('UsersTable', () => {
  it('lists users oldest first with the latest session and an online dot from presence', async () => {
    usePresence.setState({ usersOnline: [{ id: 'u2', username: 'bob', type: 'user', session: { displayTitle: 'Live Book', deviceInfo: { osName: 'Linux', osVersion: '6', browserName: 'Firefox' } } as never, lastSeen: null, createdAt: 2000 }] })
    setup()
    await screen.findByText('bob')
    const rows = screen.getAllByRole('row')
    expect(within(rows[1]).getAllByText('root')).toHaveLength(2)
    expect(within(rows[2]).getByText('bob')).toBeInTheDocument()
    expect(within(rows[2]).getByText('Listening: Live Book')).toBeInTheDocument()
    expect(within(rows[2]).getByText('Linux 6 Firefox')).toBeInTheDocument()
  })

  it('shows the last session when the user is offline', async () => {
    setup()
    expect(await screen.findByText('Last: Old Book')).toBeInTheDocument()
    expect(screen.getByText('Acme Phone')).toBeInTheDocument()
  })

  it('root is neither deletable nor (for non-root viewers) editable; the edit button reports the user', async () => {
    const { user, onEdit } = setup()
    await screen.findByText('bob')
    expect(screen.queryByRole('button', { name: /delete user root/i })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /edit user bob/i }))
    expect(onEdit).toHaveBeenCalledWith(expect.objectContaining({ id: 'u2' }))
  })

  it('an admin viewer gets no edit button for root', async () => {
    setup(vi.fn(), mk('u3', 'adm', 'admin', 3000))
    await screen.findByText('bob')
    expect(screen.getByRole('button', { name: /edit user bob/i })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /edit user root/i })).not.toBeInTheDocument()
  })

  it('delete confirms, then DELETE /api/users/:id', async () => {
    let deleted = ''
    server.use(http.delete(apiPath('/api/users/u2'), () => ((deleted = 'u2'), HttpResponse.json({}))))
    const success = vi.spyOn(toast, 'success')
    const { user } = setup()
    await user.click(await screen.findByRole('button', { name: /delete user bob/i }))
    expect(deleted).toBe('')
    useUiStore.getState().confirm?.callback(true)
    await waitFor(() => expect(deleted).toBe('u2'))
    await waitFor(() => expect(success).toHaveBeenCalledWith('User deleted'))
  })
})
