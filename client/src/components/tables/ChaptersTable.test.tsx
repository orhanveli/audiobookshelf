import { act, screen } from '@testing-library/react'
import { expect, test, vi } from 'vitest'
import type { LibraryItem } from '@/api/types/library-item'
import { bus } from '@/lib/bus'
import { usePlayerStore } from '@/stores/player'
import { useUiStore } from '@/stores/ui'
import { makeUser, signIn } from '@/test/app'
import { renderWithProviders } from '@/test/render'
import { ChaptersTable } from './ChaptersTable'

const item = {
  id: 'li1',
  libraryId: 'lib1',
  mediaType: 'book',
  media: {
    coverPath: null,
    duration: 300,
    chapters: [
      { id: 0, start: 0, end: 100, title: 'Intro' },
      { id: 1, start: 120, end: 300, title: 'Middle' }
    ],
    metadata: { title: 'Book One', authors: [{ id: 'a', name: 'Author A' }] }
  }
} as unknown as LibraryItem

const expected = { libraryItemId: 'li1', episodeId: null, startTime: 120, queueItems: [{ libraryItemId: 'li1', libraryId: 'lib1', episodeId: null, title: 'Book One', subtitle: 'Author A', caption: '', duration: 300, coverPath: null }] }

test('expands on click; a start time asks before playing from it, or plays at once while this item streams', async () => {
  signIn(makeUser('root'))
  const play = vi.fn()
  const off = bus.on('play-item', play)
  const { user } = renderWithProviders(<ChaptersTable libraryItem={item} />)

  await user.click(await screen.findByText('Chapters'))
  expect(screen.getByText('Middle')).toBeInTheDocument()
  expect(screen.getByRole('link', { name: 'Edit Chapters' })).toHaveAttribute('href', '/audiobook/li1/chapters')

  await user.click(screen.getByText('2:00'))
  const confirm = useUiStore.getState().confirm
  expect(confirm?.message).toBe('Start playback for "Book One" at 2:00?')
  act(() => confirm?.callback(true))
  expect(play).toHaveBeenCalledWith(expected)

  act(() => usePlayerStore.setState({ streamLibraryItem: item }))
  await user.click(screen.getByText('2:00'))
  expect(play).toHaveBeenCalledTimes(2)
  off()
})

test('keepOpen shows the rows without the toggle; a user without update sees no edit button', async () => {
  signIn(makeUser('user'))
  renderWithProviders(<ChaptersTable libraryItem={item} keepOpen />)
  expect(await screen.findByText('Intro')).toBeInTheDocument()
  expect(screen.queryByText('Edit Chapters')).toBeNull()
})
