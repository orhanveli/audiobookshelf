import { fireEvent, screen, waitFor } from '@testing-library/react'
import { describe, expect, test } from 'vitest'
import type { ShelfSeries } from '@/api/types/bookshelf'
import { makeUser } from '@/test/app'
import { LocationProbe, progress, setupLibrary } from '@/test/bookshelf'
import { renderWithProviders } from '@/test/render'
import { LazySeriesCard, type LazySeriesCardProps } from './LazySeriesCard'

// cypress/tests/components/cards/LazySeriesCard.cy.js
const series = {
  id: '1',
  name: 'The Lord of the Rings',
  nameIgnorePrefix: 'Lord of the Rings',
  books: [
    { id: '1', updatedAt: /* 04/14/2024 */ 1713099600000, addedAt: 1713099600000, media: { coverPath: 'cover1.jpg' }, title: 'The Fellowship of the Ring' },
    { id: '2', updatedAt: /* 04/15/2024 */ 1713186000000, addedAt: 1713186000000, media: { coverPath: 'cover2.jpg' }, title: 'The Two Towers' },
    { id: '3', updatedAt: /* 04/16/2024 */ 1713272400000, addedAt: 1713272400000, media: { coverPath: 'cover3.jpg' }, title: 'The Return of the King' }
  ],
  addedAt: /* 04/17/2024 */ 1713358800000,
  totalDuration: /* 7h 30m */ 3600 * 7 + 60 * 30,
  rssFeed: { id: 'feed', entityType: 'series', entityId: '1', feedUrl: 'https://example.com/feed.rss' }
} as unknown as ShelfSeries

async function renderCard(props: Partial<LazySeriesCardProps> = {}) {
  const result = renderWithProviders(
    <>
      <LazySeriesCard index={0} bookshelfView={1} seriesMount={series} sortingIgnorePrefix={false} orderBy="addedAt" {...props} />
      <LocationProbe />
    </>
  )
  await screen.findByTestId('card')
  return result
}

describe('LazySeriesCard (cypress LazySeriesCard.cy.js)', () => {
  test('renders the component', async () => {
    setupLibrary()
    await renderCard()
    expect(screen.getByTestId('card')).toHaveStyle({ width: '384px' })
    expect(screen.getByTestId('covers-area')).toHaveStyle({ height: '192px' })
    expect(screen.getByTestId('seriesLengthMarker')).toHaveTextContent(/^3$/)
    expect(screen.queryByTestId('seriesProgressBar')).toBeNull()
    expect(screen.getByTestId('hoveringDisplayTitle')).toHaveClass('opacity-0')
    expect(screen.getByTestId('rssFeedMarker')).toBeVisible()
    expect(screen.queryByTestId('standardBottomDisplayTitle')).toBeNull()
    expect(screen.getByTestId('detailBottomDisplayTitle')).toHaveTextContent('The Lord of the Rings')
    expect(screen.getByTestId('detailBottomSortLine')).toHaveTextContent('Added 04/17/2024')
  })

  test('shows series name and hides rss feed marker on mouseover', async () => {
    setupLibrary()
    await renderCard()
    fireEvent.mouseOver(screen.getByTestId('card'))
    expect(screen.getByTestId('hoveringDisplayTitle')).not.toHaveClass('opacity-0')
    expect(screen.getByTestId('hoveringDisplayTitle')).toHaveTextContent('The Lord of the Rings')
    expect(screen.queryByTestId('rssFeedMarker')).toBeNull()
  })

  test('routes properly when clicked', async () => {
    setupLibrary()
    const { user } = await renderCard()
    await user.click(screen.getByTestId('card'))
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent(/^\/library\/library-123\/series\/1$/))
  })

  test('shows progress bar when progress is available', async () => {
    setupLibrary({ user: makeUser('root', { mediaProgress: [progress('1', { isFinished: true }), progress('2', { progress: 0.5 })] }) })
    await renderCard()
    const bar = screen.getByTestId('seriesProgressBar')
    expect(bar).toHaveClass('bg-yellow-400')
    expect(parseFloat(bar.style.width)).toBeCloseTo(((1 + 0.5) / 3) * 100, 5)
  })

  test('shows full green progress bar when all books are finished', async () => {
    setupLibrary({ user: makeUser('root', { mediaProgress: ['1', '2', '3'].map((id) => progress(id, { isFinished: true })) }) })
    await renderCard()
    expect(screen.getByTestId('seriesProgressBar')).toHaveClass('bg-success')
    expect(screen.getByTestId('seriesProgressBar').style.width).toBe('100%')
  })

  test('hides the rss feed marker when there is no rss feed', async () => {
    setupLibrary()
    await renderCard({ seriesMount: { ...series, rssFeed: null } })
    expect(screen.queryByTestId('rssFeedMarker')).toBeNull()
  })

  test('shows the standard bottom display when bookshelf view is 0', async () => {
    setupLibrary()
    await renderCard({ bookshelfView: 0 })
    expect(screen.getByTestId('standardBottomDisplayTitle')).toBeVisible()
    expect(screen.queryByTestId('detailBottomDisplayTitle')).toBeNull()
  })

  test('shows total duration in sort line when orderBy is totalDuration', async () => {
    setupLibrary()
    await renderCard({ orderBy: 'totalDuration' })
    expect(screen.getByTestId('detailBottomSortLine')).toHaveTextContent('Duration 7h 30m')
  })

  test('shows last book updated date in sort line when orderBy is lastBookUpdated', async () => {
    setupLibrary()
    await renderCard({ orderBy: 'lastBookUpdated' })
    expect(screen.getByTestId('detailBottomSortLine')).toHaveTextContent('Last Book Updated 04/16/2024')
  })

  test('shows last book added date in sort line when orderBy is lastBookAdded', async () => {
    setupLibrary()
    await renderCard({ orderBy: 'lastBookAdded' })
    expect(screen.getByTestId('detailBottomSortLine')).toHaveTextContent('Last Book Added 04/16/2024')
  })

  test('shows nameIgnorePrefix when sortingIgnorePrefix is true', async () => {
    setupLibrary()
    await renderCard({ sortingIgnorePrefix: true })
    expect(screen.getByTestId('detailBottomDisplayTitle')).toHaveTextContent(/^Lord of the Rings$/)
  })
})
