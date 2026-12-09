import { act, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw/http'
import { describe, expect, it, vi } from 'vitest'
import { bus } from '@/lib/bus'
import { makeUser } from '@/test/app'
import { fakeSocketModule } from '@/test/fake-socket'
import { makeBook, makePodcast, setupEditModal } from '@/test/item-edit-fixtures'
import { apiPath, server } from '@/test/msw'
import { useUiStore } from '@/stores/ui'
import { availableTabs } from './EditModal'

vi.mock('socket.io-client', () => fakeSocketModule())

const tabNames = () => screen.getAllByRole('tab').map((t) => t.textContent)
const all = { canUpdate: true, canDownload: true, isAdminOrUp: true, isMissing: false, isEBookOnly: false }
const ids = (o: Partial<typeof all> & { mediaType: string | null }) => availableTabs({ ...all, ...o }).map((t) => t.id)

describe('availableTabs (legacy EditModal rules)', () => {
  it('orders and filters by media type', () => {
    expect(ids({ mediaType: 'book' })).toEqual(['details', 'cover', 'chapters', 'files', 'match', 'tools'])
    expect(ids({ mediaType: 'podcast' })).toEqual(['details', 'cover', 'episodes', 'files', 'match', 'schedule'])
  })

  it('needs update or download; tools and files go by download, the rest by update', () => {
    expect(ids({ mediaType: 'book', canUpdate: false, canDownload: false })).toEqual([])
    expect(ids({ mediaType: 'book', canUpdate: false, isAdminOrUp: false })).toEqual(['files'])
    expect(ids({ mediaType: 'book', canDownload: false, isAdminOrUp: false })).toEqual(['details', 'cover', 'chapters', 'match'])
  })

  it('drops tools for a missing item and chapters for an ebook-only book', () => {
    expect(ids({ mediaType: 'book', isMissing: true })).not.toContain('tools')
    expect(ids({ mediaType: 'book', isEBookOnly: true })).not.toContain('chapters')
  })
})

describe('EditModal', () => {
  it('opens on details, fetches the expanded item and shows its tabs and title', async () => {
    const { itemGets } = setupEditModal()
    expect(await screen.findByRole('heading', { name: 'Book li1', level: 1 })).toBeInTheDocument()
    expect(itemGets).toEqual(['li1?expanded=1'])
    expect(tabNames()).toEqual(['Details', 'Cover', 'Chapters', 'Files', 'Match', 'Tools'])
    expect(screen.getByRole('tab', { name: 'Details' })).toHaveAttribute('aria-selected', 'true')
  })

  it('shows the podcast tabs; a user without admin gets no tools or schedule', async () => {
    setupEditModal({ item: makePodcast(), user: makeUser('user', { permissions: { download: true, update: true, delete: false, upload: false, accessAllLibraries: true, accessAllTags: true, accessExplicitContent: true } }) })
    await screen.findByRole('heading', { name: 'Pod Show', level: 1 })
    expect(tabNames()).toEqual(['Details', 'Cover', 'Episodes', 'Files', 'Match'])
  })

  it('openGlobalModal with tab match opens on Match', async () => {
    server.use(http.get(apiPath('/api/search/books'), () => HttpResponse.json([])))
    setupEditModal({ tab: 'match' })
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Match' })).toHaveAttribute('aria-selected', 'true'))
    expect(await screen.findByRole('button', { name: 'Search' })).toBeInTheDocument()
  })

  it('falls back to the first tab when the wanted one is not available, and closes when none is', async () => {
    setupEditModal({ tab: 'schedule' })
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Details' })).toHaveAttribute('aria-selected', 'true'))
    act(() => useUiStore.getState().closeGlobalModal('editItem'))
    expect(screen.queryByRole('tablist')).toBeNull()
  })

  it('closes at once for a user who can neither update nor download', async () => {
    setupEditModal({ user: makeUser('guest', { permissions: { download: false, update: false, delete: false, upload: false, accessAllLibraries: true, accessAllTags: true, accessExplicitContent: true } }) })
    await waitFor(() => expect(useUiStore.getState().modals.editItem).toBeUndefined())
  })

  it('prev/next arrows and ArrowLeft/ArrowRight hotkeys move through bookshelfBookIds', async () => {
    const { itemGets } = setupEditModal({ item: makeBook('li2'), items: [makeBook('li1'), makeBook('li3')], bookshelfBookIds: ['li1', 'li2', 'li3'] })
    await screen.findByRole('heading', { name: 'Book li2', level: 1 })
    // Legacy labels the back arrow "Next" and the forward arrow "Previous".
    await act(async () => screen.getByRole('button', { name: 'Previous' }).click())
    expect(await screen.findByRole('heading', { name: 'Book li3', level: 1 })).toBeInTheDocument()
    expect(useUiStore.getState().modals.editItem?.libraryItem.id).toBe('li3')
    expect(screen.getByRole('button', { name: 'Previous', hidden: true }).parentElement).toHaveStyle({ display: 'none' })

    act(() => bus.emit('modal-hotkey', 'ArrowLeft'))
    expect(await screen.findByRole('heading', { name: 'Book li2', level: 1 })).toBeInTheDocument()
    act(() => bus.emit('modal-hotkey', 'ArrowLeft'))
    expect(await screen.findByRole('heading', { name: 'Book li1', level: 1 })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Next', hidden: true }).parentElement).toHaveStyle({ display: 'none' })
    act(() => bus.emit('modal-hotkey', 'ArrowRight'))
    expect(await screen.findByRole('heading', { name: 'Book li2', level: 1 })).toBeInTheDocument()
    expect(itemGets).toEqual(['li2?expanded=1', 'li3?expanded=1', 'li2?expanded=1', 'li1?expanded=1', 'li2?expanded=1'])
  })

  it('socket item_updated for the open item re-inits the form, even with unsaved edits (P4-R19)', async () => {
    const { socket, user } = setupEditModal()
    const title = await screen.findByLabelText('Title')
    await user.clear(title)
    await user.type(title, 'Unsaved')
    socket().trigger('item_updated', makeBook('other', { title: 'Other' }))
    expect(screen.getByLabelText('Title')).toHaveValue('Unsaved')
    socket().trigger('item_updated', makeBook('li1', { title: 'From server' }))
    await waitFor(() => expect(screen.getByLabelText('Title')).toHaveValue('From server'))
    expect(screen.getByRole('heading', { name: 'From server', level: 1 })).toBeInTheDocument()
  })
})
