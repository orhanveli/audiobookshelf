import { screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw/http'
import { describe, expect, it, vi } from 'vitest'
import { qk } from '@/api/keys'
import type { EReaderDevice, User } from '@/api/types/user'
import { browser } from '@/lib/browser'
import * as socket from '@/lib/socket'
import { toast } from '@/lib/toast'
import { useUiStore } from '@/stores/ui'
import { makeUser, serverSettings } from '@/test/app'
import { apiPath, server } from '@/test/msw'
import { renderWithProviders } from '@/test/render'
import { Page } from './account'

// The page's `navigate` calls, still passed to the real router (`renderWithProviders` keeps its router to itself).
const navigateCalls = vi.hoisted(() => vi.fn())
vi.mock('@tanstack/react-router', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@tanstack/react-router')>()
  return {
    ...mod,
    useNavigate: () => {
      const navigate = mod.useNavigate()
      return ((opts: unknown) => (navigateCalls(opts), navigate(opts as never))) as typeof navigate
    }
  }
})

const session = (id: string, extra: object = {}) => ({ id, ipAddress: '10.0.0.' + id, userAgent: 'UA ' + id, deviceInfo: { osName: 'Linux', browserName: 'Firefox ' + id }, createdAt: 1, updatedAt: Date.now() - 60_000, current: false, ...extra })

async function setup(opts: { user?: User; devices?: EReaderDevice[]; numPages?: number; methods?: string[] } = {}) {
  const sessionRequests: string[] = []
  server.use(
    http.get(apiPath('/api/me/sessions'), ({ request }) => {
      const url = new URL(request.url)
      sessionRequests.push(url.search)
      const page = Number(url.searchParams.get('page'))
      return HttpResponse.json({ sessions: page === 0 ? [session('1', { current: true }), session('2')] : [session('3')], page, numPages: opts.numPages ?? 1, total: 3, itemsPerPage: 10 })
    })
  )
  const user = opts.user ?? makeUser('user', { permissions: { ...makeUser('user').permissions, createEreader: true } })
  const result = renderWithProviders(<Page />, { session: { user, accessToken: 'tok', serverSettings: { ...serverSettings, authActiveAuthMethods: opts.methods ?? ['local'] }, ereaderDevices: opts.devices ?? [] } })
  await screen.findByRole('heading', { name: 'Account' })
  return { sessionRequests, ...result }
}

const confirmYes = () => {
  const confirm = useUiStore.getState().confirm
  if (!confirm) throw new Error('no confirm prompt')
  useUiStore.getState().closeConfirm()
  confirm.callback(true)
}

describe('account page', () => {
  it('change password: mismatch and unchanged are rejected locally; otherwise PATCH /api/me/password with password and newPassword', async () => {
    const bodies: unknown[] = []
    server.use(http.patch(apiPath('/api/me/password'), async ({ request }) => (bodies.push(await request.json()), HttpResponse.json({}))))
    const error = vi.spyOn(toast, 'error')
    const success = vi.spyOn(toast, 'success')
    const { user } = await setup()
    // Hidden (legacy v-show) until all three fields are filled.
    expect(screen.queryByRole('button', { name: 'Submit' })).toBeNull()
    const [current, next, confirm] = [screen.getByLabelText('Password'), screen.getByLabelText('New Password'), screen.getByLabelText('Confirm Password')]
    await user.type(current, 'old')
    await user.type(next, 'new1')
    await user.type(confirm, 'new2')
    await user.click(screen.getByRole('button', { name: 'Submit' }))
    expect(error).toHaveBeenLastCalledWith('Passwords do not match')
    await user.clear(next)
    await user.type(next, 'old')
    await user.clear(confirm)
    await user.type(confirm, 'old')
    await user.click(screen.getByRole('button', { name: 'Submit' }))
    expect(error).toHaveBeenLastCalledWith('New password cannot match old password')
    expect(bodies).toEqual([])

    await user.clear(next)
    await user.type(next, 'new')
    await user.clear(confirm)
    await user.type(confirm, 'new')
    await user.click(screen.getByRole('button', { name: 'Submit' }))
    await waitFor(() => expect(success).toHaveBeenCalledWith('Password changed successfully'))
    expect(bodies).toEqual([{ password: 'old', newPassword: 'new' }])
    expect(current).toHaveValue('')
  })

  it('a failed password change shows the server text; guests and servers without local auth get no form', async () => {
    server.use(http.patch(apiPath('/api/me/password'), () => new HttpResponse('Invalid password', { status: 403 })))
    const error = vi.spyOn(toast, 'error')
    const { user, unmount } = await setup({ user: makeUser('root') })
    expect(screen.getByText(/Root user is the only user that can have an empty password/)).toBeInTheDocument()
    await user.type(screen.getByLabelText('Password'), 'a')
    await user.type(screen.getByLabelText('New Password'), 'b')
    await user.type(screen.getByLabelText('Confirm Password'), 'b')
    await user.click(screen.getByRole('button', { name: 'Submit' }))
    await waitFor(() => expect(error).toHaveBeenCalledWith('Invalid password'))
    unmount()

    await setup({ methods: ['openid'] })
    expect(screen.queryByText('Change Password')).toBeNull()
  })

  it('language select applies the language and the page re-renders in it', async () => {
    const { user } = await setup()
    await user.click(screen.getByRole('button', { name: 'English' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Deutsch' }))
    expect(await screen.findByRole('heading', { name: 'Konto' })).toBeInTheDocument()
    expect(localStorage.getItem('lang')).toBe('de')
  })

  it('e-reader devices: add posts the user-only devices plus the new one; delete posts the rest', async () => {
    const bodies: unknown[] = []
    server.use(
      http.post(apiPath('/api/me/ereader-devices'), async ({ request }) => {
        const body = (await request.json()) as { ereaderDevices: EReaderDevice[] }
        bodies.push(body)
        return HttpResponse.json({ ereaderDevices: body.ereaderDevices })
      })
    )
    const mine: EReaderDevice = { name: 'Kindle', email: 'k@x.test', availabilityOption: 'specificUsers', users: ['user-id'] }
    const shared: EReaderDevice = { name: 'Shared', email: 's@x.test', availabilityOption: 'specificUsers', users: ['user-id', 'other'] }
    const { user } = await setup({ devices: [mine, shared] })
    const sharedRow = screen.getByText('Shared').closest('tr') as HTMLElement
    expect(within(sharedRow).getByRole('button', { name: 'Delete' })).toBeDisabled()

    await user.click(screen.getByRole('button', { name: 'Add Device' }))
    const dialog = await screen.findByRole('dialog', { name: 'Create Device' })
    await user.click(within(dialog).getByRole('button', { name: 'Submit' }))
    expect(bodies).toEqual([])
    await user.type(within(dialog).getByLabelText('Name'), ' Kobo ')
    await user.type(within(dialog).getByLabelText('Email'), 'kobo@x.test')
    await user.click(within(dialog).getByRole('button', { name: 'Submit' }))
    await waitFor(() => expect(bodies).toHaveLength(1))
    expect(bodies[0]).toEqual({ ereaderDevices: [mine, { name: 'Kobo', email: 'kobo@x.test', availabilityOption: 'specificUsers', users: ['user-id'] }] })
    expect(await screen.findByText('Kobo')).toBeInTheDocument()
    // The list now holds what the server returned (the shared device is gone, as legacy).
    expect(screen.queryByText('Shared')).toBeNull()

    await user.click(within(screen.getByText('Kindle').closest('tr') as HTMLElement).getByRole('button', { name: 'Delete' }))
    expect(useUiStore.getState().confirm?.message).toBe('Are you sure you want to delete e-reader device "Kindle"?')
    confirmYes()
    await waitFor(() => expect(bodies).toHaveLength(2))
    expect(bodies[1]).toEqual({ ereaderDevices: [{ name: 'Kobo', email: 'kobo@x.test', availabilityOption: 'specificUsers', users: ['user-id'] }] })
    await waitFor(() => expect(screen.queryByText('Kindle')).toBeNull())
  })

  it('e-reader table is only for non-admin users with createEreader', async () => {
    await setup({ user: makeUser('admin', { permissions: { ...makeUser('admin').permissions, createEreader: true } }) })
    expect(screen.queryByText('Ereader Devices')).toBeNull()
  })

  it('auth sessions: lists page 0, pages, and revokes a session with DELETE then reloads the page', async () => {
    const deleted: string[] = []
    server.use(http.delete(apiPath('/api/me/sessions/:id'), ({ params }) => (deleted.push(params.id as string), HttpResponse.json({}))))
    const { user, sessionRequests } = await setup({ numPages: 2 })
    expect(await screen.findByText('Linux / Firefox 1')).toBeInTheDocument()
    expect(sessionRequests).toEqual(['?page=0&itemsPerPage=10'])
    expect(screen.getByText('Page 1 of 2')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Next' }))
    expect(await screen.findByText('Linux / Firefox 3')).toBeInTheDocument()
    expect(sessionRequests).toEqual(['?page=0&itemsPerPage=10', '?page=1&itemsPerPage=10'])

    await user.click(within(screen.getByText('Linux / Firefox 3').closest('tr') as HTMLElement).getByRole('button', { name: 'Delete' }))
    expect(useUiStore.getState().confirm?.message).toBe('Are you sure you want to log out of "Linux / Firefox 3"?')
    confirmYes()
    await waitFor(() => expect(deleted).toEqual(['3']))
    // The page had one row left, so the previous page reloads.
    await waitFor(() => expect(sessionRequests.at(-1)).toBe('?page=0&itemsPerPage=10'))
  })

  it('guests see no sessions and no "all devices" logout', async () => {
    const { sessionRequests } = await setup({ user: makeUser('guest') })
    expect(screen.queryByText('Sessions')).toBeNull()
    expect(screen.queryByRole('button', { name: /Logout All Devices/ })).toBeNull()
    expect(sessionRequests).toEqual([])
  })

  it('logout: disconnects the socket, removes the token and the collection/playlist caches, POSTs /logout and goes to /login without OpenID auto launch', async () => {
    const logouts: string[] = []
    server.use(http.post(apiPath('/logout'), ({ request }) => (logouts.push(new URL(request.url).search), HttpResponse.json({ redirect_url: null }))))
    const disconnect = vi.spyOn(socket, 'disconnectSocket')
    const { user, queryClient } = await setup()
    localStorage.setItem('token', 'tok')
    queryClient.setQueryData(qk.libraryCollections('lib1'), [{ id: 'c1' }])
    queryClient.setQueryData(qk.libraryPlaylists('lib1'), [{ id: 'p1' }])
    queryClient.setQueryData(qk.libraries(), [{ id: 'lib1' }])
    await user.click(screen.getByRole('button', { name: /^logout\s*Logout$/ }))
    expect(disconnect).toHaveBeenCalled()
    expect(localStorage.getItem('token')).toBeNull()
    expect(queryClient.getQueryData(qk.libraryCollections('lib1'))).toBeUndefined()
    expect(queryClient.getQueryData(qk.libraryPlaylists('lib1'))).toBeUndefined()
    expect(queryClient.getQueryData(qk.libraries())).toEqual([{ id: 'lib1' }])
    await waitFor(() => expect(logouts).toEqual(['']))
    await waitFor(() => expect(navigateCalls).toHaveBeenLastCalledWith({ to: '/login', search: { autoLaunch: '0' } }))
  })

  it('logout of all devices sends ?allDevices=1 and follows redirect_url; revoking the current session logs out', async () => {
    const logouts: string[] = []
    server.use(http.post(apiPath('/logout'), ({ request }) => (logouts.push(new URL(request.url).search), HttpResponse.json({ redirect_url: 'https://idp.example/logout' }))))
    const assign = vi.spyOn(browser, 'assign').mockImplementation(() => {})
    const { user } = await setup()
    await user.click(screen.getByRole('button', { name: /Logout All Devices/ }))
    await waitFor(() => expect(assign).toHaveBeenCalledWith('https://idp.example/logout'))
    expect(logouts).toEqual(['?allDevices=1'])

    await user.click(within((await screen.findByText('Linux / Firefox 1')).closest('tr') as HTMLElement).getByRole('button', { name: 'Delete' }))
    confirmYes()
    await waitFor(() => expect(logouts).toEqual(['?allDevices=1', '']))
  })
})
