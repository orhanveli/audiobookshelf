import { screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw/http'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { toast } from '@/lib/toast'
import { useUiStore } from '@/stores/ui'
import { apiPath, server } from '@/test/msw'
import { renderWithProviders } from '@/test/render'
import { Page } from './email'

const kindle = { name: 'Kindle', email: 'k@kindle.test', availabilityOption: 'specificUsers', users: ['u2'] }
const kobo = { name: 'Kobo', email: 'k@kobo.test', availabilityOption: 'userOrUp', users: [] }
const settings = (ereaderDevices: object[] = [kindle, kobo]) => ({ id: 'email-settings', host: 'smtp.test', port: 465, secure: true, rejectUnauthorized: true, user: 'mailer', pass: 'smtp-secret', testAddress: 't@test', fromAddress: 'f@test', ereaderDevices })

function setup(devices?: object[]) {
  let userLoads = 0
  server.use(
    http.get(apiPath('/api/emails/settings'), () => HttpResponse.json({ settings: settings(devices) })),
    http.get(
      apiPath('/api/users'),
      () => (
        userLoads++,
        HttpResponse.json({
          users: [
            { id: 'u2', username: 'bob', createdAt: 2 },
            { id: 'u1', username: 'amy', createdAt: 1 }
          ]
        })
      )
    )
  )
  const r = renderWithProviders(<Page />, { session: { user: { id: 'me', type: 'root', permissions: {} } as never } })
  return { ...r, userLoads: () => userLoads }
}

const row = async (name: string) => (await screen.findByText(name)).closest('tr') as HTMLElement

describe('config/email', () => {
  afterEach(() => vi.restoreAllMocks())

  it('loads settings and devices; specific users are loaded once for the accessible-by column', async () => {
    const { userLoads } = setup()
    expect(await screen.findByDisplayValue('smtp.test')).toBeInTheDocument()
    expect(within(await row('Kindle')).getByText('bob')).toBeInTheDocument()
    expect(within(await row('Kobo')).getByText('Users (excluding Guests)')).toBeInTheDocument()
    expect(userLoads()).toBe(1)
  })

  it('no specific-user device: /api/users is not requested', async () => {
    const { userLoads } = setup([kobo])
    await row('Kobo')
    expect(userLoads()).toBe(0)
  })

  it('Test is shown while unchanged and posts /api/emails/test; editing shows Reset and enables Save', async () => {
    let tested = false
    server.use(http.post(apiPath('/api/emails/test'), () => ((tested = true), HttpResponse.json({}))))
    const { user } = setup()
    const host = await screen.findByDisplayValue('smtp.test')
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Test' }))
    await waitFor(() => expect(tested).toBe(true))
    await user.type(host, 'x')
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled()
    await user.click(screen.getByRole('button', { name: 'Reset' }))
    expect(screen.getByDisplayValue('smtp.test')).toBeInTheDocument()
  })

  it('save: PATCH /api/emails/settings with the eight fields, port as a number', async () => {
    let body: unknown
    server.use(http.patch(apiPath('/api/emails/settings'), async ({ request }) => ((body = await request.json()), HttpResponse.json({ settings: { ...settings(), port: 587 } }))))
    const success = vi.spyOn(toast, 'success')
    const { user } = setup()
    // The form starts with legacy's defaults (port 465) until the settings arrive.
    await screen.findByDisplayValue('smtp.test')
    const port = screen.getByDisplayValue('465')
    await user.clear(port)
    await user.type(port, '587')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(body).toEqual({ host: 'smtp.test', port: 587, secure: true, rejectUnauthorized: true, user: 'mailer', pass: 'smtp-secret', testAddress: 't@test', fromAddress: 'f@test' }))
    await waitFor(() => expect(success).toHaveBeenCalled())
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
  })

  it('delete device: confirm, POST /api/emails/ereader-devices with the full list minus it', async () => {
    let body: unknown
    server.use(http.post(apiPath('/api/emails/ereader-devices'), async ({ request }) => ((body = await request.json()), HttpResponse.json({ ereaderDevices: [kindle] }))))
    const { user } = setup()
    await user.click(within(await row('Kobo')).getByRole('button', { name: 'delete' }))
    expect(useUiStore.getState().confirm?.message).toContain('Kobo')
    useUiStore.getState().confirm?.callback(true)
    await waitFor(() => expect(body).toEqual({ ereaderDevices: [kindle] }))
    await waitFor(() => expect(screen.queryByText('Kobo')).not.toBeInTheDocument())
  })

  it('add device: name/email required, duplicate name rejected, POST the full list plus the new device', async () => {
    let body: unknown
    const newDevice = { name: 'Nook', email: 'n@nook.test', availabilityOption: 'adminOrUp', users: [] }
    server.use(http.post(apiPath('/api/emails/ereader-devices'), async ({ request }) => ((body = await request.json()), HttpResponse.json({ ereaderDevices: [kindle, kobo, newDevice] }))))
    const error = vi.spyOn(toast, 'error')
    const { user } = setup()
    await row('Kobo')
    await user.click(screen.getByRole('button', { name: 'Add Device' }))
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('button', { name: 'Submit' }))
    expect(error).toHaveBeenLastCalledWith('Name and email are required')
    const [name, email] = within(dialog).getAllByRole('textbox')
    await user.type(name, 'Kobo')
    await user.type(email, ' n@nook.test ')
    await user.click(within(dialog).getByRole('button', { name: 'Submit' }))
    expect(error).toHaveBeenLastCalledWith('Ereader device with that name already exists')
    await user.clear(name)
    await user.type(name, 'Nook')
    await user.click(within(dialog).getByRole('button', { name: 'Submit' }))
    await waitFor(() => expect(body).toEqual({ ereaderDevices: [kindle, kobo, newDevice] }))
    expect(await screen.findByText('Nook')).toBeInTheDocument()
  })

  it('edit device: specific users require one user; POST replaces the device in the list', async () => {
    let body: { ereaderDevices: object[] } | undefined = undefined
    server.use(http.post(apiPath('/api/emails/ereader-devices'), async ({ request }) => ((body = (await request.json()) as { ereaderDevices: object[] }), HttpResponse.json({ ereaderDevices: body.ereaderDevices }))))
    const { user } = setup()
    await user.click(within(await row('Kindle')).getByRole('button', { name: 'edit' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByDisplayValue('Kindle')).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: /Device is available to/ }))
    await user.click(screen.getByRole('menuitem', { name: /Admin users only/ }))
    await user.click(within(dialog).getByRole('button', { name: 'Submit' }))
    await waitFor(() => expect(body).toEqual({ ereaderDevices: [kobo, { ...kindle, availabilityOption: 'adminOrUp', users: [] }] }))
  })
})
