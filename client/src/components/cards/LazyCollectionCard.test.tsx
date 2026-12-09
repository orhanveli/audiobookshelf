import { fireEvent, screen, waitFor } from '@testing-library/react'
import { describe, expect, test, vi } from 'vitest'
import { makeUser } from '@/test/app'
import { LocationProbe, makeBook, setupLibrary } from '@/test/bookshelf'
import { renderWithProviders } from '@/test/render'
import { GroupCard } from './GroupCard'
import { LazyCollectionCard } from './LazyCollectionCard'
import { LazyPlaylistCard } from './LazyPlaylistCard'

const collection = { id: 'col-1', name: 'Favourites', books: [makeBook()], rssFeed: { id: 'f' } }
const playlist = { id: 'pl-1', name: 'Commute', items: [{ libraryItemId: '1', libraryItem: makeBook() }] }

describe('LazyCollectionCard', () => {
  test('shows the name, the rss icon and edits on hover; a click opens the collection', async () => {
    setupLibrary()
    const onEdit = vi.fn()
    const { user } = renderWithProviders(
      <>
        <LazyCollectionCard index={2} collectionMount={collection as never} onEdit={onEdit} />
        <LocationProbe />
      </>
    )
    const card = await screen.findByRole('button')
    expect(card).toHaveAttribute('id', 'collection-card-2')
    expect(card).toHaveStyle({ width: '384px' })
    expect(screen.getByText('Favourites')).toBeInTheDocument()
    expect(screen.getByText('rss_feed')).toBeInTheDocument()
    fireEvent.mouseOver(card)
    expect(screen.queryByText('rss_feed')).toBeNull()
    await user.click(screen.getByText('edit'))
    expect(onEdit).toHaveBeenCalledWith(collection)
    expect(screen.getByTestId('location')).toHaveTextContent(/^\/$/)
    await user.click(card)
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent(/^\/collection\/col-1$/))
  })

  test('a user who cannot update gets no edit button', async () => {
    setupLibrary({ user: makeUser('user') })
    renderWithProviders(<LazyCollectionCard index={0} collectionMount={collection as never} />)
    fireEvent.mouseOver(await screen.findByRole('button'))
    expect(screen.getByText('edit').closest('div[style*="display: none"]')).not.toBeNull()
  })
})

describe('LazyPlaylistCard', () => {
  test('is square, shows the name and opens the playlist', async () => {
    setupLibrary()
    const { user } = renderWithProviders(
      <>
        <LazyPlaylistCard index={0} playlistMount={playlist as never} />
        <LocationProbe />
      </>
    )
    const card = await screen.findByRole('button')
    expect(card).toHaveStyle({ width: '192px' })
    expect(card.style.fontSize).toBe('1rem')
    expect(screen.getByText('Commute')).toBeInTheDocument()
    await user.click(card)
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent(/^\/playlist\/pl-1$/))
  })
})

describe('GroupCard', () => {
  test('links to the bookshelf filtered by the group and shows the book count', async () => {
    setupLibrary()
    renderWithProviders(<GroupCard group={{ type: 'genres', name: 'Fantasy', books: [makeBook(), makeBook({ id: '2' })] } as never} />)
    expect(await screen.findByRole('link')).toHaveAttribute('href', '/library/library-123/bookshelf?filter=genres.RmFudGFzeQ%3D%3D')
    expect(screen.getByText('2')).toBeInTheDocument()
    expect(screen.getByText('Fantasy')).toBeInTheDocument()
  })
})
