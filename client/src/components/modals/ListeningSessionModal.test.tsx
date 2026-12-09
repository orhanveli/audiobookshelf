import { screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw/http'
import { describe, expect, it, vi } from 'vitest'
import type { ListeningSession } from '@/api/types/config'
import { useUiStore } from '@/stores/ui'
import { apiPath, server } from '@/test/msw'
import { renderWithProviders } from '@/test/render'
import { ListeningSessionModal } from './ListeningSessionModal'

const session = {
  id: 's1',
  userId: 'u1',
  user: { id: 'u1', username: 'bob' },
  displayTitle: 'Book',
  displayAuthor: 'Ann',
  libraryId: 'l1',
  libraryItemId: 'li1',
  mediaType: 'book',
  playMethod: 0,
  mediaPlayer: 'html5',
  startedAt: 1000,
  updatedAt: 2000,
  timeListening: 60,
  startTime: 0,
  currentTime: 30,
  duration: 120,
  deviceInfo: { clientName: 'Abs', clientVersion: '1', ipAddress: '1.2.3.4' }
} as unknown as ListeningSession

function open(s: ListeningSession) {
  const handlers = { onRemovedSession: vi.fn(), onClosedSession: vi.fn(), onOpenChange: vi.fn() }
  return { ...renderWithProviders(<ListeningSessionModal open session={s} {...handlers} />, { session: { serverSettings: { dateFormat: 'MM/dd/yyyy', timeFormat: 'HH:mm' } as never } }), ...handlers }
}

describe('ListeningSessionModal', () => {
  it('shows the session, its user and device', async () => {
    open(session)
    expect(await screen.findByRole('dialog', { name: 'Session s1' })).toBeInTheDocument()
    expect(screen.getByText('bob')).toBeInTheDocument()
    expect(screen.getByText('Direct Play')).toBeInTheDocument()
    expect(screen.getByText('Abs 1')).toBeInTheDocument()
    expect(screen.getByText('1.2.3.4')).toBeInTheDocument()
  })

  it('a closed session is deleted after a confirm: DELETE /api/sessions/:id', async () => {
    let deleted = false
    server.use(http.delete(apiPath('/api/sessions/s1'), () => ((deleted = true), HttpResponse.json({}))))
    const { user, onRemovedSession, onOpenChange } = open(session)
    await user.click(await screen.findByRole('button', { name: 'Delete' }))
    expect(deleted).toBe(false)
    useUiStore.getState().confirm?.callback(true)
    await waitFor(() => expect(onRemovedSession).toHaveBeenCalled())
    expect(deleted).toBe(true)
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('an open session is closed: POST /api/session/:id/close', async () => {
    let closed = false
    server.use(http.post(apiPath('/api/session/s1/close'), () => ((closed = true), HttpResponse.json({}))))
    const { user, onClosedSession } = open({ ...session, open: true })
    await user.click(await screen.findByRole('button', { name: 'Close Open Session' }))
    await waitFor(() => expect(onClosedSession).toHaveBeenCalled())
    expect(closed).toBe(true)
  })

  it('a share session has neither user nor delete/close', async () => {
    open({ ...session, mediaPlayer: 'web-share' })
    await screen.findByRole('dialog', { name: 'Session s1' })
    expect(screen.queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Close Open Session' })).not.toBeInTheDocument()
    expect(screen.queryByText('bob')).not.toBeInTheDocument()
  })
})
