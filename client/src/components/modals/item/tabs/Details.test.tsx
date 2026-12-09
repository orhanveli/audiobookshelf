import { screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { toast } from '@/lib/toast'
import { useUiStore } from '@/stores/ui'
import { fakeSocketModule } from '@/test/fake-socket'
import { makeBook, makePodcast, recordRequests, setupEditModal } from '@/test/item-edit-fixtures'

vi.mock('socket.io-client', () => fakeSocketModule())

describe('Details tab', () => {
  it('Save sends only the changed fields to PATCH /api/items/:id/media', async () => {
    const calls = recordRequests()
    const success = vi.spyOn(toast, 'success')
    const { user } = setupEditModal()
    const title = await screen.findByLabelText('Title')
    await user.clear(title)
    await user.type(title, '  New title  ')
    await user.type(screen.getByLabelText('ISBN'), '123')
    await user.click(screen.getAllByRole('button', { name: 'Save' })[0])
    await waitFor(() => expect(calls).toHaveLength(1))
    // Trim-whitespace fields are trimmed as legacy's blur did.
    expect(calls[0]).toMatchObject({ method: 'PATCH', path: '/api/items/li1/media', body: { metadata: { title: 'New title', isbn: '123' } } })
    await waitFor(() => expect(success).toHaveBeenCalledWith('Item details updated'))
    expect(useUiStore.getState().modals.editItem).toBeDefined()
  })

  it('no changes: the legacy info toast and no request', async () => {
    const calls = recordRequests()
    const info = vi.spyOn(toast, 'info')
    const { user } = setupEditModal()
    await screen.findByLabelText('Title')
    await user.click(screen.getAllByRole('button', { name: 'Save' })[0])
    expect(info).toHaveBeenCalledWith('No updates were necessary')
    expect(calls).toEqual([])
  })

  it('untouched stored whitespace is no change (legacy trims only on a real blur)', async () => {
    const calls = recordRequests()
    const info = vi.spyOn(toast, 'info')
    const { user } = setupEditModal({ item: makeBook('li1', { title: 'Foo ' }) })
    await screen.findByLabelText('Title')
    await user.click(screen.getAllByRole('button', { name: 'Save' })[0])
    expect(info).toHaveBeenCalledWith('No updates were necessary')
    expect(calls).toEqual([])
  })

  it('Save & Close closes after the request (also when nothing changed)', async () => {
    recordRequests()
    const { user } = setupEditModal()
    await screen.findByLabelText('Title')
    await user.click(screen.getByRole('button', { name: 'Save & Close' }))
    await waitFor(() => expect(useUiStore.getState().modals.editItem).toBeUndefined())
  })

  it('quick match posts the provider, title and author names', async () => {
    const calls = recordRequests({ 'POST /api/items/li1/match': { updated: true } })
    const { user } = setupEditModal()
    await screen.findByLabelText('Title')
    await user.click(screen.getByRole('button', { name: 'Quick Match' }))
    await waitFor(() => expect(calls).toHaveLength(1))
    expect(calls[0]).toMatchObject({ method: 'POST', path: '/api/items/li1/match', body: { provider: 'audible', title: 'Book li1', author: 'Author A' } })
  })

  it('re-scan is POST /api/items/:id/scan (legacy Details.vue, P4-R19)', async () => {
    const calls = recordRequests({ 'POST /api/items/li1/scan': { result: 'UPDATED' } })
    const success = vi.spyOn(toast, 'success')
    const { user } = setupEditModal()
    await screen.findByLabelText('Title')
    await user.click(screen.getByRole('button', { name: 'Re-Scan' }))
    await waitFor(() => expect(success).toHaveBeenCalledWith('Re-Scan complete item was updated'))
    expect(calls[0]).toMatchObject({ method: 'POST', path: '/api/items/li1/scan' })
  })

  it('the podcast form sends its own fields', async () => {
    const calls = recordRequests()
    const { user } = setupEditModal({ item: makePodcast() })
    const author = await screen.findByLabelText('Author')
    await user.clear(author)
    await user.type(author, 'New host')
    await user.click(screen.getAllByRole('button', { name: 'Save' })[0])
    await waitFor(() => expect(calls).toHaveLength(1))
    expect(calls[0]).toMatchObject({ path: '/api/items/pod1/media', body: { metadata: { author: 'New host' } } })
  })
})
