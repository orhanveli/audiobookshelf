import { fireEvent, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw/http'
import { describe, expect, test, vi } from 'vitest'
import type { ShelfLibraryItem } from '@/api/types/bookshelf'
import { bus } from '@/lib/bus'
import { Constants } from '@/lib/constants'
import { usePlayerStore } from '@/stores/player'
import { useSession } from '@/stores/session'
import { useUiStore } from '@/stores/ui'
import { updateUserSettings } from '@/stores/user-settings'
import { makeUser } from '@/test/app'
import { LIBRARY_ID, LocationProbe, loadImage, makeBook, progress, setupLibrary } from '@/test/bookshelf'
import { apiPath, server } from '@/test/msw'
import { renderWithProviders } from '@/test/render'
import { LazyBookCard, type LazyBookCardProps } from './LazyBookCard'

async function renderCard(book: ShelfLibraryItem = makeBook(), props: Partial<LazyBookCardProps> = {}, opts: { load?: [number, number] | false } = {}) {
  const result = renderWithProviders(
    <>
      <LazyBookCard index={0} bookMount={book} bookshelfView={Constants.BookshelfView.DETAIL} continueListeningShelf={false} filterBy={null} sortingIgnorePrefix={false} orderBy={null} {...props} />
      <LocationProbe />
    </>
  )
  const img = await screen.findByTestId('coverImage')
  if (opts.load !== false) loadImage(img, ...(opts.load ?? [400, 400]))
  return result
}

const collapsedSeries = { id: 'series-123', name: 'The Lord of the Rings', nameIgnorePrefix: 'Lord of the Rings', numBooks: 3, libraryItemIds: ['1', '2', '3'] }

describe('LazyBookCard (cypress LazyBookCard.cy.js)', () => {
  test('renders the component correctly', async () => {
    setupLibrary()
    await renderCard()

    expect(screen.getByTestId('titleImageNotReady')).not.toBeVisible()
    expect(screen.getByTestId('coverImage')).toHaveStyle({ opacity: '1' })
    expect(screen.getByTestId('coverBg')).not.toBeVisible()
    expect(screen.getByTestId('overlay')).not.toBeVisible()
    expect(screen.getByTestId('detailBottom')).toBeVisible()
    expect(screen.getByTestId('title')).toHaveTextContent('The Fellowship of the Ring')
    expect(screen.queryByTestId('explicitIndicator')).toBeNull()
    expect(screen.getByTestId('line2')).toHaveTextContent('J. R. R. Tolkien')
    expect(screen.queryByTestId('line3')).toBeNull()
    expect(screen.queryByTestId('seriesSequenceList')).toBeNull()
    expect(screen.queryByTestId('booksInSeries')).toBeNull()
    expect(screen.getByTestId('placeholderTitle')).toBeVisible()
    expect(screen.getByTestId('placeholderTitleText')).toHaveTextContent('The Fellowship of the Ring')
    expect(screen.getByTestId('placeholderAuthor')).toBeVisible()
    expect(screen.getByTestId('placeholderAuthorText')).toHaveTextContent('J. R. R. Tolkien')
    // Cypress "be.hidden": zero width
    expect(screen.getByTestId('progressBar')).toHaveStyle({ width: '0px' })
    expect(screen.queryByTestId('loadingSpinner')).toBeNull()
    expect(screen.queryByTestId('seriesNameOverlay')).toBeNull()
    expect(screen.queryByTestId('errorTooltip')).toBeNull()
    expect(screen.queryByTestId('rssFeed')).toBeNull()
    expect(screen.queryByTestId('seriesSequence')).toBeNull()
    expect(screen.queryByTestId('podcastEpisodeNumber')).toBeNull()
    // Square covers: 192 × 192
    expect(screen.getByTestId('coverArea')).toHaveStyle({ height: '192px' })
    expect(document.getElementById('book-card-0')).toHaveStyle({ minWidth: '192px', maxWidth: '192px' })
  })

  test('shows subtitle when showSubtitles settings is true', async () => {
    setupLibrary()
    updateUserSettings({ showSubtitles: true })
    await renderCard()
    expect(screen.getByTestId('titleImageNotReady')).not.toBeVisible()
    expect(screen.getByTestId('subtitle')).toBeVisible()
    expect(screen.getByTestId('subtitle')).toHaveTextContent('The Lord of the Rings, Book 1')
  })

  test('shows overlay on mouseover', async () => {
    setupLibrary()
    await renderCard()
    fireEvent.mouseOver(document.getElementById('book-card-0') as HTMLElement)

    expect(screen.getByTestId('overlay')).toBeVisible()
    expect(screen.getByTestId('playButton')).toBeVisible()
    expect(screen.getByTestId('readButton')).not.toBeVisible()
    expect(screen.getByTestId('editButton')).toBeVisible()
    expect(screen.getByTestId('selectedRadioButton')).toBeVisible()
    expect(screen.getByTestId('selectedRadioButton')).toHaveTextContent('radio_button_unchecked')
    expect(screen.getByTestId('moreButton')).toBeVisible()
    expect(screen.queryByTestId('ebookFormat')).toBeNull()
  })

  test('routes to item page when clicked', async () => {
    setupLibrary()
    const { user } = await renderCard()
    await user.click(document.getElementById('book-card-0') as HTMLElement)
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent(/^\/item\/1$/))
  })

  test('shows titleImageNotReady and sets opacity 0 on coverImage when image not ready', async () => {
    setupLibrary()
    await renderCard(makeBook(), {}, { load: false })
    expect(screen.getByTestId('titleImageNotReady')).toBeVisible()
    expect(screen.getByTestId('coverImage')).toHaveStyle({ opacity: '0' })
  })

  test('shows coverBg when coverImage has different aspect ratio', async () => {
    setupLibrary()
    await renderCard(makeBook({ media: { coverPath: 'cover1.jpg' } }), {}, { load: [400, 640] })
    expect(screen.getByTestId('coverBg')).toBeVisible()
    expect(screen.getByTestId('coverImage')).toHaveClass('object-contain')
  })

  test('hides coverBg when coverImage has same aspect ratio', async () => {
    setupLibrary()
    await renderCard(makeBook({ media: { coverPath: 'cover2.jpg' } }), {}, { load: [400, 400] })
    expect(screen.getByTestId('coverBg')).not.toBeVisible()
    expect(screen.getByTestId('coverImage')).toHaveClass('object-fill')
  })

  test('hides placeholderTitle and placeholderAuthor when book has cover', async () => {
    setupLibrary()
    await renderCard(makeBook({ media: { coverPath: 'cover1.jpg' } }), {}, { load: [400, 640] })
    expect(screen.queryByTestId('placeholderTitle')).toBeNull()
    expect(screen.queryByTestId('placeholderAuthor')).toBeNull()
  })

  test('hides detailBottom when bookShelfView is STANDARD', async () => {
    setupLibrary()
    await renderCard(makeBook(), { bookshelfView: Constants.BookshelfView.STANDARD })
    expect(screen.queryByTestId('detailBottom')).toBeNull()
  })

  test('shows explicit indicator when book is explicit', async () => {
    setupLibrary()
    await renderCard(makeBook({ metadata: { explicit: true } }))
    expect(screen.getByText('explicit')).toBeVisible()
  })

  describe('when collapsedSeries is present', () => {
    test('shows the collapsed series', async () => {
      setupLibrary()
      await renderCard(makeBook({ collapsedSeries }))
      expect(screen.queryByTestId('seriesSequenceList')).toBeNull()
      expect(screen.getByTestId('booksInSeries')).toHaveTextContent(/^3$/)
      expect(screen.getByTestId('title')).toHaveTextContent('The Lord of the Rings')
      expect(screen.getByTestId('line2').textContent).toBe(' ')
      expect(screen.getByTestId('progressBar')).toHaveStyle({ width: '0px' })
    })

    test('shows the seriesNameOverlay on mouseover', async () => {
      setupLibrary()
      await renderCard(makeBook({ collapsedSeries, metadata: { series: { id: 'series-456', name: 'Middle Earth Chronicles', sequence: 1 } } }))
      fireEvent.mouseOver(document.getElementById('book-card-0') as HTMLElement)
      expect(screen.getByTestId('seriesNameOverlay')).toBeVisible()
      expect(screen.getByTestId('seriesNameOverlay')).toHaveTextContent('The Lord of the Rings')
    })

    test('shows the seriesSequenceList when collapsed series has a sequence list', async () => {
      setupLibrary()
      await renderCard(makeBook({ collapsedSeries: { ...collapsedSeries, seriesSequenceList: '1-3' } }))
      expect(screen.getByTestId('seriesSequenceList')).toHaveTextContent(/^#1-3$/)
      expect(screen.queryByTestId('booksInSeries')).toBeNull()
    })

    test('routes to the series page when clicked', async () => {
      setupLibrary()
      const { user } = await renderCard(makeBook({ collapsedSeries }))
      await user.click(document.getElementById('book-card-0') as HTMLElement)
      await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent(/^\/library\/library-123\/series\/series-123$/))
    })

    test('shows the series progress bar when series has progress', async () => {
      setupLibrary({ user: makeUser('root', { mediaProgress: [progress('1', { isFinished: true }), progress('2', { progress: 0.5 })] }) })
      await renderCard(makeBook({ collapsedSeries }))
      const bar = screen.getByTestId('progressBar')
      expect(bar).toHaveClass('bg-yellow-400')
      expect(parseFloat(bar.style.width)).toBeCloseTo(((1 + 0.5) / 3) * 192, 2)
    })

    test('shows full green progress bar when all books are finished', async () => {
      setupLibrary({ user: makeUser('root', { mediaProgress: ['1', '2', '3'].map((id) => progress(id, { isFinished: true })) }) })
      await renderCard(makeBook({ collapsedSeries }))
      expect(screen.getByTestId('progressBar')).toHaveClass('bg-success')
      expect(screen.getByTestId('progressBar')).toHaveStyle({ width: '192px' })
    })
  })
})

describe('LazyBookCard behaviour', () => {
  test('standard covers are 192 / 1.6 wide', async () => {
    setupLibrary({ square: false })
    await renderCard()
    expect(document.getElementById('book-card-0')).toHaveStyle({ minWidth: '120px' })
  })

  test('play emits play-item with the queue item', async () => {
    setupLibrary()
    const play = vi.fn()
    const off = bus.on('play-item', play)
    const { user } = await renderCard()
    fireEvent.mouseOver(document.getElementById('book-card-0') as HTMLElement)
    await user.click(screen.getByText('play_arrow'))
    expect(play).toHaveBeenCalledWith({ libraryItemId: '1', episodeId: null, queueItems: [{ libraryItemId: '1', libraryId: LIBRARY_ID, episodeId: null, title: 'The Fellowship of the Ring', subtitle: 'J. R. R. Tolkien', caption: '', duration: null, coverPath: null }] })
    expect(screen.getByTestId('location')).toHaveTextContent(/^\/$/)
    off()
  })

  test('the select button selects without navigating; in selection mode a click toggles', async () => {
    setupLibrary()
    const onSelect = vi.fn()
    const { user } = await renderCard(makeBook(), { onSelect })
    fireEvent.mouseOver(document.getElementById('book-card-0') as HTMLElement)
    await user.click(screen.getByTestId('selectedRadioButton'))
    expect(onSelect).toHaveBeenCalledWith({ entity: expect.objectContaining({ id: '1' }), shiftKey: false })
    useUiStore.getState().toggleMediaItemSelected({ id: '1', mediaType: 'book' })
    await waitFor(() => expect(screen.getByTestId('selectedRadioButton')).toHaveTextContent('radio_button_checked'))
    expect(screen.getByTestId('editButton')).not.toBeVisible()
    await user.click(document.getElementById('book-card-0') as HTMLElement)
    expect(onSelect).toHaveBeenCalledTimes(2)
    expect(screen.getByTestId('location')).toHaveTextContent(/^\/$/)
  })

  test('more menu: mark as finished patches progress; Files opens the edit tab', async () => {
    setupLibrary()
    const patch = vi.fn()
    server.use(
      http.patch(apiPath('/api/me/progress/1'), async ({ request }) => {
        patch(await request.json())
        return HttpResponse.json({})
      })
    )
    const onEdit = vi.fn()
    const { user } = await renderCard(makeBook(), { onEdit })
    fireEvent.mouseOver(document.getElementById('book-card-0') as HTMLElement)
    await user.click(screen.getByTestId('moreButton'))
    expect(screen.getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['Mark as Finished', 'Add to Collection', 'Add to Playlist', 'Share', 'Files', 'Match', 'Re-Scan', 'Delete'])
    await user.click(screen.getByRole('menuitem', { name: 'Mark as Finished' }))
    await waitFor(() => expect(patch).toHaveBeenCalledWith({ isFinished: true }))
    expect(screen.getByTestId('location')).toHaveTextContent(/^\/$/)

    await user.click(screen.getByTestId('moreButton'))
    await user.click(screen.getByRole('menuitem', { name: 'Files' }))
    expect(onEdit).toHaveBeenCalledWith(expect.objectContaining({ id: '1' }), 'files')
  })

  test('more menu for a user without permissions: finished only; queue items while streaming', async () => {
    setupLibrary({ user: makeUser('user') })
    usePlayerStore.setState({ streamLibraryItem: makeBook({ id: 'other' }) })
    const { user } = await renderCard()
    fireEvent.mouseOver(document.getElementById('book-card-0') as HTMLElement)
    expect(screen.queryByTestId('editButton')).toBeNull()
    await user.click(screen.getByTestId('moreButton'))
    expect(screen.getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['Mark as Finished', 'Add to Playlist', 'Add to queue'])
    await user.click(screen.getByRole('menuitem', { name: 'Add to queue' }))
    expect(usePlayerStore.getState().queueItems).toMatchObject([{ libraryItemId: '1' }])
  })

  test('an item in progress asks before marking finished', async () => {
    setupLibrary({ user: makeUser('root', { mediaProgress: [progress('1', { progress: 0.4 })] }) })
    const { user } = await renderCard()
    fireEvent.mouseOver(document.getElementById('book-card-0') as HTMLElement)
    await user.click(screen.getByTestId('moreButton'))
    await user.click(screen.getByRole('menuitem', { name: 'Mark as Finished' }))
    expect(useUiStore.getState().confirm?.message).toBe('Are you sure you want to mark "The Fellowship of the Ring" as finished?')
  })

  test('error marker, rss and share icons', async () => {
    setupLibrary()
    await renderCard(makeBook({ isMissing: true, rssFeed: { id: 'f', entityType: 'libraryItem', entityId: '1', feedUrl: 'x' }, mediaItemShare: { id: 's' } as ShelfLibraryItem['mediaItemShare'] }))
    expect(screen.getByTestId('errorTooltip')).toBeInTheDocument()
    expect(screen.getByTestId('rssFeed')).toBeInTheDocument()
    expect(screen.getByTestId('mediaItemShare').style.top).toBe('2em')
  })

  test('sort line follows orderBy', async () => {
    setupLibrary()
    useSession.setState({ serverSettings: { ...useSession.getState().serverSettings, dateFormat: 'MM/dd/yyyy' } as never })
    await renderCard(makeBook({ addedAt: Date.UTC(2024, 3, 17, 12) }), { orderBy: 'addedAt' })
    expect(screen.getByTestId('line3')).toHaveTextContent('Added 04/17/2024')
  })
})
