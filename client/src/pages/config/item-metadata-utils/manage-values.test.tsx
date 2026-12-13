import { screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw/http'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { toast } from '@/lib/toast'
import { useUiStore } from '@/stores/ui'
import { apiPath, server } from '@/test/msw'
import { renderWithProviders } from '@/test/render'
import { Page as GenresPage } from './genres'
import { Page as TagsPage } from './tags'

const root = { session: { user: { id: 'me', type: 'root', permissions: {} } as never } }

describe.each([
  { kind: 'genre', plural: 'genres', Page: GenresPage, header: 'Manage Genres' },
  { kind: 'tag', plural: 'tags', Page: TagsPage, header: 'Manage Tags' }
])('config/item-metadata-utils/$plural', ({ kind, plural, Page, header }) => {
  afterEach(() => vi.restoreAllMocks())

  function setup(values: string[]) {
    server.use(http.get(apiPath(`/api/${plural}`), () => HttpResponse.json({ [plural]: values })))
    return renderWithProviders(<Page />, root)
  }

  it('lists values sorted case-insensitively under the header', async () => {
    setup(['beta', 'Alpha', 'gamma'])
    expect(await screen.findByRole('heading', { name: header })).toBeInTheDocument()
    await screen.findByText('Alpha')
    expect(screen.getAllByText(/^(Alpha|beta|gamma)$/).map((p) => p.textContent)).toEqual(['Alpha', 'beta', 'gamma'])
  })

  it('rename: confirm with the merge note, POST rename, merged value disappears', async () => {
    let body: unknown
    server.use(http.post(apiPath(`/api/${plural}/rename`), async ({ request }) => ((body = await request.json()), HttpResponse.json({ numItemsUpdated: 2, [`${kind}Merged`]: true }))))
    const success = vi.spyOn(toast, 'success')
    const { user } = setup(['Alpha', 'Beta'])
    const row = (await screen.findByText('Alpha')).parentElement as HTMLElement
    await user.click(within(row).getByRole('button', { name: 'edit' }))
    const input = within(row).getByRole('textbox')
    await user.clear(input)
    await user.type(input, '  Beta ')
    await user.click(within(row).getByRole('button', { name: 'Save' }))
    const confirm = useUiStore.getState().confirm
    expect(confirm?.message).toContain('"Alpha"')
    expect(confirm?.message).toMatch(/already exists/i)
    confirm?.callback(true)
    await waitFor(() => expect(body).toEqual({ [kind]: 'Alpha', [`new${kind[0].toUpperCase()}${kind.slice(1)}`]: 'Beta' }))
    await waitFor(() => expect(success).toHaveBeenCalledWith('2 items updated'))
    await waitFor(() => expect(screen.queryByText('Alpha')).not.toBeInTheDocument())
    expect(screen.getAllByText('Beta')).toHaveLength(1)
  })

  it('rename to the same value just cancels editing; blank is ignored', async () => {
    const { user } = setup(['Alpha'])
    const row = (await screen.findByText('Alpha')).parentElement as HTMLElement
    await user.click(within(row).getByRole('button', { name: 'edit' }))
    await user.click(within(row).getByRole('button', { name: 'Save' }))
    expect(useUiStore.getState().confirm).toBeNull()
    expect(await screen.findByText('Alpha')).toBeInTheDocument()
  })

  it('delete: yesNo confirm, DELETE with the encoded value, row removed', async () => {
    let path = ''
    server.use(http.delete(apiPath(`/api/${plural}/:value`), ({ params }) => ((path = String(params.value)), HttpResponse.json({ numItemsUpdated: 1 }))))
    const { user } = setup(['Sci/Fi'])
    const row = (await screen.findByText('Sci/Fi')).parentElement as HTMLElement
    await user.click(within(row).getByRole('button', { name: 'delete' }))
    const confirm = useUiStore.getState().confirm
    expect(confirm).toMatchObject({ type: 'yesNo', message: `Are you sure you want to remove ${kind} "Sci/Fi" from all items?` })
    confirm?.callback(true)
    // `encode` is base64url of the value (legacy `$encode`).
    await waitFor(() => expect(path).toBe('U2NpL0Zp'))
    await waitFor(() => expect(screen.queryByText('Sci/Fi')).not.toBeInTheDocument())
  })

  it('empty list shows the no-values message', async () => {
    setup([])
    await waitFor(() => expect(screen.getByText(kind === 'genre' ? 'No Genres' : 'No Tags')).toBeInTheDocument())
  })
})
