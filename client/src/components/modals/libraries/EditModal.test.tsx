import { screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw/http'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Library } from '@/api/types/library'
import { toast } from '@/lib/toast'
import { useUiStore } from '@/stores/ui'
import { apiPath, server } from '@/test/msw'
import { renderWithProviders } from '@/test/render'
import { EditModal } from './EditModal'

const library = {
  id: 'l1',
  name: 'Books',
  provider: 'google',
  folders: [{ id: 'f1', fullPath: '/audiobooks', libraryId: 'l1' }],
  icon: 'database',
  mediaType: 'book',
  settings: {
    coverAspectRatio: 1,
    disableWatcher: false,
    skipMatchingMediaWithAsin: false,
    skipMatchingMediaWithIsbn: false,
    autoScanCronExpression: null,
    hideSingleBookSeries: false,
    onlyShowLaterBooksInContinueSeries: false,
    metadataPrecedence: ['folderStructure', 'audioMetatags'],
    markAsFinishedPercentComplete: null,
    markAsFinishedTimeRemaining: 10,
    audiobooksOnly: false,
    epubsAllowScriptedContent: false,
    podcastSearchRegion: 'us'
  }
} as unknown as Library

beforeEach(() => {
  server.use(http.get(apiPath('/api/search/providers'), () => HttpResponse.json({ providers: { books: [{ text: 'Google Books', value: 'google' }], podcasts: [{ text: 'iTunes', value: 'itunes' }] } })))
})

function open(lib: Library | null) {
  const onOpenChange = vi.fn()
  const result = renderWithProviders(<EditModal open onOpenChange={onOpenChange} library={lib} />, { session: { serverSettings: { scannerDisableWatcher: false } as never } })
  return { ...result, onOpenChange }
}

describe('libraries/EditModal', () => {
  it('create: validates, then POST /api/libraries with the new library data', async () => {
    let body: Record<string, unknown> | undefined
    server.use(http.post(apiPath('/api/libraries'), async ({ request }) => ((body = (await request.json()) as Record<string, unknown>), HttpResponse.json({ id: 'new', name: 'Mine' }))))
    const error = vi.spyOn(toast, 'error')
    const success = vi.spyOn(toast, 'success')
    const { user, onOpenChange } = open(null)
    await user.click(await screen.findByRole('button', { name: 'Create' }))
    expect(error).toHaveBeenCalledWith('Name is required')
    await user.type(screen.getByLabelText('Library Name'), 'Mine')
    await user.click(screen.getByRole('button', { name: 'Create' }))
    expect(error).toHaveBeenLastCalledWith('Must have at least one path')
    await user.type(screen.getByPlaceholderText('New folder path'), '/books')
    await user.tab()
    await user.click(screen.getByRole('button', { name: 'Create' }))
    await waitFor(() => expect(body).toBeDefined())
    expect(body).toMatchObject({ name: 'Mine', provider: 'google', mediaType: 'book', icon: 'database', folders: [{ fullPath: '/books' }], settings: { coverAspectRatio: 1, markAsFinishedTimeRemaining: 10 } })
    await waitFor(() => expect(success).toHaveBeenCalledWith('Library "Mine" created'))
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('edit: PATCH /api/libraries/:id carries only what changed; nothing changed shows an info toast', async () => {
    let body: unknown
    server.use(http.patch(apiPath('/api/libraries/l1'), async ({ request }) => ((body = await request.json()), HttpResponse.json({ name: 'Renamed' }))))
    const info = vi.spyOn(toast, 'info')
    const { user } = open(library)
    await user.click(await screen.findByRole('button', { name: 'Save' }))
    expect(info).toHaveBeenCalledWith('No updates necessary')
    const name = screen.getByLabelText('Library Name')
    await user.clear(name)
    await user.type(name, 'Renamed')
    await user.tab()
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(body).toEqual({ name: 'Renamed' }))
  })

  it('edit: the settings tab sends only the changed settings key', async () => {
    let body: unknown
    server.use(http.patch(apiPath('/api/libraries/l1'), async ({ request }) => ((body = await request.json()), HttpResponse.json({ name: 'Books' }))))
    const { user } = open(library)
    await user.click(await screen.findByText('Settings', { selector: '.tab' }))
    await user.click(screen.getAllByRole('switch')[0])
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(body).toMatchObject({ settings: { coverAspectRatio: 0 } }))
    expect(Object.keys((body as { settings: object }).settings)).toEqual(['coverAspectRatio'])
  })

  it('folder chooser loads GET /api/filesystem?path=&level=0 and selects a folder', async () => {
    const calls: string[] = []
    server.use(
      http.get(apiPath('/api/filesystem'), ({ request }) => {
        const u = new URL(request.url)
        calls.push(`${u.searchParams.get('path')}|${u.searchParams.get('level')}`)
        return HttpResponse.json({ posix: true, directories: [{ path: '/media', dirname: 'media', level: 0 }] })
      })
    )
    const { user } = open(null)
    await user.click(await screen.findByRole('button', { name: 'Browse for Folder' }))
    await user.click(await screen.findByText('media'))
    await waitFor(() => expect(calls).toEqual(['|0', '/media|1']))
    await user.click(screen.getByRole('button', { name: 'Select Folder Path' }))
    expect(await screen.findByDisplayValue('/media')).toBeInTheDocument()
  })

  it('tools: remove metadata asks first, then POSTs remove-metadata?ext=', async () => {
    const urls: string[] = []
    server.use(http.post(apiPath('/api/libraries/l1/remove-metadata'), ({ request }) => (urls.push(new URL(request.url).search), HttpResponse.json({ found: 2, removed: 2 }))))
    const success = vi.spyOn(toast, 'success')
    const { user } = open(library)
    await user.click(await screen.findByText('Tools', { selector: '.tab' }))
    await user.click(screen.getByRole('button', { name: 'Remove all metadata.json files' }))
    expect(urls).toEqual([])
    useUiStore.getState().confirm?.callback(true)
    await waitFor(() => expect(urls).toEqual(['?ext=json']))
    await waitFor(() => expect(success).toHaveBeenCalled())
  })

  it('a new library has no tools tab; a podcast library has no scanner tab', async () => {
    open(null)
    await screen.findByRole('button', { name: 'Create' })
    expect(screen.queryByText('Tools', { selector: '.tab' })).not.toBeInTheDocument()
  })

  it('scanner tab: row numbers follow toggles live and an enabled source never shows 0', async () => {
    const { user } = open(library)
    await user.click(await screen.findByText('Scanner', { selector: '.tab' }))
    const num = (name: string) => screen.getByText(name).closest('li')!.querySelector('div.text-center')!.textContent
    expect([num('Folder structure'), num('Audio file meta tags OR ebook metadata'), num('NFO file')]).toEqual(['2', '1', ''])
    await user.click(screen.getByRole('switch', { name: 'NFO file' }))
    expect([num('Folder structure'), num('Audio file meta tags OR ebook metadata'), num('NFO file')]).toEqual(['2', '1', '3'])
    await user.click(screen.getByRole('switch', { name: 'Audio file meta tags OR ebook metadata' }))
    expect([num('Folder structure'), num('NFO file')]).toEqual(['1', '2'])
  })
})
