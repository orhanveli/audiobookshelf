import { screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw/http'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AudioBookmark } from '@/api/types/user'
import { apiPath, server } from '@/test/msw'
import { renderWithProviders } from '@/test/render'
import { serverSettings } from '@/test/app'
import { BookmarksModal, type BookmarksModalProps } from './BookmarksModal'

const bookmarks: AudioBookmark[] = [
  { libraryItemId: 'li1', title: 'Opening', time: 30, createdAt: 1 },
  { libraryItemId: 'li1', title: 'Twist', time: 3725, createdAt: 2 }
]

function setup(props: Partial<BookmarksModalProps> = {}) {
  const onOpenChange = vi.fn()
  const onSelect = vi.fn()
  const r = renderWithProviders(<BookmarksModal open onOpenChange={onOpenChange} libraryItemId="li1" bookmarks={bookmarks} currentTime={100.6} playbackRate={1} onSelect={onSelect} {...props} />, { session: { serverSettings } })
  return { ...r, onOpenChange, onSelect }
}

function record(method: 'post' | 'patch' | 'delete', path: string) {
  const calls: { url: string; body: unknown }[] = []
  server.use(
    http[method](apiPath(path), async ({ request }) => {
      const text = await request.text()
      calls.push({ url: new URL(request.url).pathname, body: text ? JSON.parse(text) : undefined })
      return HttpResponse.json({})
    })
  )
  return calls
}

afterEach(() => vi.useRealTimers())

describe('BookmarksModal', () => {
  it('lists the bookmarks with their time over the playback rate', async () => {
    setup({ playbackRate: 2 })
    expect(await screen.findByText('Opening')).toBeInTheDocument()
    expect(screen.getByText('0:15')).toBeInTheDocument()
    expect(screen.getByText('31:02')).toBeInTheDocument()
  })

  it('shows the empty message without bookmarks', async () => {
    setup({ bookmarks: [] })
    expect(await screen.findByText('No Bookmarks')).toBeInTheDocument()
  })

  it('creates a bookmark at the floored time with the note as title, then closes', async () => {
    const calls = record('post', '/api/me/item/:id/bookmark')
    const { user, onOpenChange } = setup()
    await user.type(await screen.findByPlaceholderText('Note'), 'My note')
    await user.click(screen.getByRole('button', { name: 'add' }))
    await waitFor(() => expect(calls).toHaveLength(1))
    expect(calls[0]).toEqual({ url: apiPath('/api/me/item/li1/bookmark'), body: { title: 'My note', time: 100 } })
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('defaults the title to the formatted date and time', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 0, 2, 15, 4))
    const calls = record('post', '/api/me/item/:id/bookmark')
    const { user } = setup()
    await user.click(await screen.findByRole('button', { name: 'add' }))
    await waitFor(() => expect(calls).toHaveLength(1))
    expect(calls[0].body).toEqual({ title: '01/02/2026 15:04', time: 100 })
  })

  it('hides the create form within 1 s of an existing bookmark, or with hideCreate', async () => {
    const { unmount } = setup({ currentTime: 30.9 })
    await screen.findByText('Opening')
    expect(screen.queryByPlaceholderText('Note')).toBeNull()
    unmount()
    setup({ hideCreate: true })
    await screen.findByText('Opening')
    expect(screen.queryByPlaceholderText('Note')).toBeNull()
  })

  it('renames a bookmark with PATCH', async () => {
    const calls = record('patch', '/api/me/item/:id/bookmark')
    const { user, onSelect } = setup()
    const row = (await screen.findByText('Opening')).closest('[data-testid="bookmark-item"]') as HTMLElement
    await user.click(within(row).getByText('edit'))
    const input = within(row).getByPlaceholderText('Note')
    await user.clear(input)
    await user.type(input, 'Start{Enter}')
    await waitFor(() => expect(calls).toHaveLength(1))
    expect(calls[0]).toEqual({ url: apiPath('/api/me/item/li1/bookmark'), body: { libraryItemId: 'li1', title: 'Start', time: 30, createdAt: 1 } })
    expect(onSelect).not.toHaveBeenCalled()
  })

  it('deletes a bookmark by time and closes', async () => {
    const calls = record('delete', '/api/me/item/:id/bookmark/:time')
    const { user, onOpenChange } = setup()
    const row = (await screen.findByText('Twist')).closest('[data-testid="bookmark-item"]') as HTMLElement
    await user.click(within(row).getByText('delete'))
    await waitFor(() => expect(calls).toHaveLength(1))
    expect(calls[0].url).toBe(apiPath('/api/me/item/li1/bookmark/3725'))
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('selecting a bookmark reports it (the player seeks)', async () => {
    const { user, onSelect } = setup()
    await user.click(await screen.findByText('Twist'))
    expect(onSelect).toHaveBeenCalledWith(bookmarks[1])
  })
})
