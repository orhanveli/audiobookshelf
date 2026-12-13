import { configure, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw/http'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { routerBasePath } from '@/config'
import { browser } from '@/lib/browser'
import * as download from '@/lib/download'
import { api } from '@/lib/http'
import { toast } from '@/lib/toast'
import { useUiStore } from '@/stores/ui'
import { apiPath, server } from '@/test/msw'
import { renderWithProviders } from '@/test/render'
import { Page } from './backups'

const backup = (id: string, createdAt: number, extra: object = {}) => ({ id, key: id, path: `backups\\${id}.audiobookshelf`, createdAt, fileSize: 2048, serverVersion: '2.39.0', ...extra })
const settings = { dateFormat: 'MM/dd/yyyy', timeFormat: 'HH:mm', backupSchedule: '30 1 * * *', backupsToKeep: 2, maxBackupSize: 1 }

const state = { backupLocation: '/metadata/backups' }

function setup(opts: { backups?: object[]; path?: string; backupPathEnvSet?: boolean; strict?: boolean } = {}) {
  // StrictMode nested inside the test router does not re-run mount effects; RTL's option wraps the root like main.tsx.
  configure({ reactStrictMode: !!opts.strict })
  state.backupLocation = '/metadata/backups'
  server.use(http.get(apiPath('/api/backups'), () => HttpResponse.json({ backups: opts.backups ?? [backup('b1', 1000), backup('b2', 2000)], backupLocation: state.backupLocation, backupPathEnvSet: !!opts.backupPathEnvSet })))
  return renderWithProviders(<Page />, { path: opts.path, session: { accessToken: 'tok123', user: { id: 'me', type: 'root', permissions: {} } as never, serverSettings: { ...settings } as never } })
}

function captureSettings() {
  const bodies: unknown[] = []
  server.use(http.patch(apiPath('/api/settings'), async ({ request }) => (bodies.push(await request.json()), HttpResponse.json({ success: true, serverSettings: settings }))))
  return bodies
}

describe('config/backups', () => {
  afterEach(() => vi.restoreAllMocks())

  it('lists backups newest first with the backup location', async () => {
    setup()
    expect(await screen.findByText('/metadata/backups')).toBeInTheDocument()
    expect(screen.getAllByText(/\.audiobookshelf$/).map((e) => e.textContent)).toEqual(['/backups/b2.audiobookshelf', '/backups/b1.audiobookshelf'])
  })

  it('create: POST /api/backups replaces the list', async () => {
    server.use(http.post(apiPath('/api/backups'), () => HttpResponse.json({ backups: [backup('b3', 3000)] })))
    const { user } = setup()
    await screen.findByText('/backups/b1.audiobookshelf')
    await user.click(screen.getByRole('button', { name: 'Create Backup' }))
    expect(await screen.findByText('/backups/b3.audiobookshelf')).toBeInTheDocument()
    expect(screen.queryByText('/backups/b1.audiobookshelf')).not.toBeInTheDocument()
  })

  it('upload: POST /api/backups/upload with FormData file', async () => {
    // jsdom's FormData cannot go through Node's fetch, so the request is checked at the `api` boundary.
    const post = vi.spyOn(api, 'post').mockResolvedValue({ backups: [backup('up', 5000)] })
    const { user, container } = setup()
    await screen.findByText('/backups/b1.audiobookshelf')
    const input = container.querySelector('input[type=file]') as HTMLInputElement
    expect(input).toHaveAttribute('accept', '.audiobookshelf')
    await user.upload(input, new File(['x'], 'b.audiobookshelf'))
    expect(await screen.findByText('/backups/up.audiobookshelf')).toBeInTheDocument()
    const [path, form] = post.mock.calls[0]
    expect(path).toBe('/api/backups/upload')
    expect(((form as FormData).get('file') as File).name).toBe('b.audiobookshelf')
  })

  it('restore: confirm dialog, GET /api/backups/:id/apply, then reload to ?backup=1', async () => {
    let applied = ''
    server.use(http.get(apiPath('/api/backups/:id/apply'), ({ params }) => ((applied = String(params.id)), HttpResponse.json({}))))
    const replace = vi.spyOn(browser, 'replace').mockImplementation(() => {})
    const { user } = setup()
    const row = (await screen.findByText('/backups/b1.audiobookshelf')).closest('tr') as HTMLElement
    await user.click(within(row).getByRole('button', { name: 'Restore' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(/Are you sure you want to restore the backup created on/)).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Restore' }))
    await waitFor(() => expect(applied).toBe('b1'))
    await waitFor(() => expect(replace).toHaveBeenCalledWith(`${routerBasePath}/config/backups?backup=1`))
  })

  it('?backup=1 shows the applied toast once under StrictMode', async () => {
    const success = vi.spyOn(toast, 'success')
    setup({ path: '/?backup=1', strict: true })
    await waitFor(() => expect(success).toHaveBeenCalledWith('Backup applied'))
    await screen.findByText(/b1/)
    expect(success).toHaveBeenCalledTimes(1)
  })

  it('an old backup shows the unsupported icon instead of Restore', async () => {
    setup({ backups: [backup('old', 1, { serverVersion: null })] })
    const row = (await screen.findByText('/backups/old.audiobookshelf')).closest('tr') as HTMLElement
    expect(within(row).queryByRole('button', { name: 'Restore' })).not.toBeInTheDocument()
    expect(within(row).getByText('error_outline')).toBeInTheDocument()
  })

  it('download keeps legacy ?token= (credential-in-URL exception)', async () => {
    const dl = vi.spyOn(download, 'downloadFile').mockImplementation(() => {})
    const { user } = setup()
    const row = (await screen.findByText('/backups/b1.audiobookshelf')).closest('tr') as HTMLElement
    await user.click(within(row).getByRole('button', { name: 'Download backup' }))
    expect(dl).toHaveBeenCalledWith(`${routerBasePath}/api/backups/b1/download?token=tok123`)
  })

  it('delete: yesNo confirm, DELETE replaces the list', async () => {
    server.use(http.delete(apiPath('/api/backups/b1'), () => HttpResponse.json({ backups: [backup('b2', 2000)] })))
    const { user } = setup()
    const row = (await screen.findByText('/backups/b1.audiobookshelf')).closest('tr') as HTMLElement
    await user.click(within(row).getByRole('button', { name: 'Delete backup' }))
    const confirm = useUiStore.getState().confirm
    expect(confirm?.type).toBe('yesNo')
    confirm?.callback(true)
    await waitFor(() => expect(screen.queryByText('/backups/b1.audiobookshelf')).not.toBeInTheDocument())
  })

  it('backup path: PATCH /api/backups/path with the trimmed path, list reloads', async () => {
    let body: unknown
    server.use(http.patch(apiPath('/api/backups/path'), async ({ request }) => ((body = await request.json()), (state.backupLocation = '/data/bk'), HttpResponse.json({}))))
    const { user } = setup()
    const loc = await screen.findByText('/metadata/backups')
    await user.click(within(loc.parentElement as HTMLElement).getByRole('button'))
    const input = screen.getByDisplayValue('/metadata/backups')
    await user.clear(input)
    await user.type(input, ' /data/bk ')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(body).toEqual({ path: '/data/bk' }))
    expect(await screen.findByText('/data/bk')).toBeInTheDocument()
  })

  it('backup path set by env: no Save button, no-edit note', async () => {
    const { user } = setup({ backupPathEnvSet: true })
    const loc = await screen.findByText('/metadata/backups')
    await user.click(within(loc.parentElement as HTMLElement).getByRole('button'))
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument()
    expect(screen.getByDisplayValue('/metadata/backups')).toBeDisabled()
  })

  it('settings: toggle off sends backupSchedule false; invalid keep count is rejected', async () => {
    const bodies = captureSettings()
    const error = vi.spyOn(toast, 'error')
    const { user } = setup()
    await screen.findByText('/metadata/backups')
    await user.click(screen.getByRole('switch'))
    await waitFor(() => expect(bodies).toEqual([{ backupSchedule: false, backupsToKeep: 2, maxBackupSize: 1 }]))
    const [keep] = screen.getAllByRole('spinbutton')
    fireEvent.change(keep, { target: { value: '0' } })
    fireEvent.blur(keep)
    await waitFor(() => expect(error).toHaveBeenCalledWith('Invalid number of backups to keep'))
    expect(bodies).toHaveLength(1)
  })

  it('schedule modal saves backupSchedule only', async () => {
    const bodies = captureSettings()
    const { user } = setup()
    await screen.findByText('/metadata/backups')
    expect(screen.getAllByText(/1:30/).length).toBeGreaterThan(0)
    await user.click(screen.getAllByRole('button', { name: 'edit' }).at(-1) as HTMLElement)
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByRole('button', { name: 'No updates were necessary' })).toBeDisabled()
    await user.click(within(dialog).getByRole('button', { name: /^Interval: / }))
    await user.click(screen.getByRole('menuitem', { name: 'Every hour' }))
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(bodies).toEqual([{ backupSchedule: '0 * * * *' }]))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })
})
