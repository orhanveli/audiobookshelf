import { act, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw/http'
import { describe, expect, it, vi } from 'vitest'
import { useUiStore } from '@/stores/ui'
import { fakeSocketModule } from '@/test/fake-socket'
import { recordRequests, setupEditModal } from '@/test/item-edit-fixtures'
import { apiPath, server } from '@/test/msw'

vi.mock('socket.io-client', () => fakeSocketModule())

describe('Tools tab', () => {
  it('links to the manager with the legacy tool values', async () => {
    setupEditModal({ tab: 'tools' })
    const links = await screen.findAllByRole('link', { name: /Open Manager/ })
    expect(links.map((l) => l.getAttribute('href'))).toEqual(['/audiobook/li1/manage?tool=m4b', '/audiobook/li1/manage?tool=embed'])
  })

  it('quick embed asks first (yes/no, HTML message), then POSTs embed-metadata', async () => {
    const calls = recordRequests()
    const { user } = setupEditModal({ tab: 'tools' })
    await user.click(await screen.findByRole('button', { name: 'Quick Embed' }))
    const confirm = useUiStore.getState().confirm
    expect(confirm).toMatchObject({ allowHtml: true, type: 'yesNo' })
    expect(calls).toEqual([])
    act(() => confirm?.callback(true))
    await waitFor(() => expect(calls).toHaveLength(1))
    expect(calls[0]).toMatchObject({ method: 'POST', path: '/api/tools/item/li1/embed-metadata' })
  })

  it('shows the queued and running alerts instead of the button', async () => {
    setupEditModal({ tab: 'tools' })
    server.use(http.get(apiPath('/api/tasks'), () => HttpResponse.json({ tasks: [{ id: 't1', action: 'embed-metadata', data: { libraryItemId: 'li1' }, isFinished: false }], queuedTaskData: { embedMetadata: [{ libraryItemId: 'li1' }, { libraryItemId: 'li9' }] } })))
    expect(await screen.findByText('Queued for quick embed (2 in queue)')).toBeInTheDocument()
    expect(screen.getByText('Quick embed in progress')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Quick Embed' })).toBeNull()
  })
})
