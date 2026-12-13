import { configure, screen, waitFor, within } from '@testing-library/react'
import { format, subDays } from 'date-fns'
import { http, HttpResponse } from 'msw/http'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { YEAR_IN_REVIEW_CANVAS, YEAR_IN_REVIEW_SHORT_CANVAS } from '@/lib/year-in-review'
import { apiPath, server } from '@/test/msw'
import { renderWithProviders } from '@/test/render'
import { useLibraryStore } from '@/stores/library'
import { Page } from './stats'

const day = (daysAgo: number) => format(subDays(new Date(), daysAgo), 'yyyy-MM-dd')
// Today 30 min, yesterday 60 min, two days ago 0, three days ago 15 min.
const listeningStats = {
  totalTime: 6300,
  days: { [day(0)]: 1800, [day(1)]: 3600, [day(3)]: 900 },
  dayOfWeek: {},
  items: {},
  recentSessions: [{ id: 's1', mediaMetadata: { title: 'Recent Book' }, updatedAt: Date.now() - 60000, timeListening: 1800 }]
}
const yearStats = {
  totalListeningSessions: 3,
  totalListeningTime: 6300,
  totalBookListeningTime: 6300,
  totalPodcastListeningTime: 0,
  topAuthors: [{ name: 'An Author', time: 100 }],
  topGenres: [{ genre: 'Fantasy', time: 100 }],
  topNarrators: [],
  mostListenedNarrator: null,
  mostListenedMonth: { month: 2, time: 100 },
  numBooksFinished: 1,
  numBooksListened: 2,
  finishedBooksWithCovers: [],
  booksWithCovers: []
}
const serverYearStats = { numBooksAdded: 2, numAuthorsAdded: 1, totalBooksAddedSize: 0, totalBooksAddedDuration: 0, booksAddedWithCovers: [], topAuthors: [], topNarrators: [], topGenres: [], totalBooksSize: 0, totalBooksDuration: 0, numListeningSessions: 3 }

const user = (type: string) => ({
  id: 'me',
  type,
  username: 'me',
  createdAt: new Date(2020, 0, 1).getTime(),
  permissions: {},
  mediaProgress: [
    { id: 'p1', isFinished: true },
    { id: 'p2', isFinished: false }
  ]
})

function setup(type = 'user', strict = false) {
  // StrictMode nested inside the test router does not re-run mount effects; RTL's option wraps the root like main.tsx.
  configure({ reactStrictMode: strict })
  const requested: string[] = []
  server.use(
    http.get(apiPath('/api/me/listening-stats'), () => HttpResponse.json(listeningStats)),
    http.get(apiPath('/api/me/stats/year/:year'), ({ params }) => (requested.push(`me/${params.year}`), HttpResponse.json(yearStats))),
    http.get(apiPath('/api/stats/year/:year'), ({ params }) => (requested.push(`server/${params.year}`), HttpResponse.json(serverYearStats)))
  )
  const r = renderWithProviders(<Page />, { session: { user: user(type) as never, serverSettings: {} as never } })
  return { ...r, requested }
}

describe('config/stats', () => {
  const sizes: number[][] = []
  beforeEach(() => {
    sizes.length = 0
    // jsdom has no canvas: a recording 2D context stub, and toDataURL records the canvas size.
    const ctx = new Proxy({ measureText: () => ({ width: 10 }), createLinearGradient: () => ({ addColorStop: () => {} }) } as Record<string, unknown>, { get: (t, k: string) => (k in t ? t[k] : () => {}), set: () => true })
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as never)
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(function (this: HTMLCanvasElement) {
      sizes.push([this.width, this.height])
      return 'data:image/png;base64,AAAA'
    })
    vi.stubGlobal(
      'Path2D',
      class {
        addPath() {}
      }
    )
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('headline numbers: items finished, days listened, minutes listening; recent sessions', async () => {
    setup()
    expect(await screen.findByText('Recent Book')).toBeInTheDocument()
    const label = (text: string) => screen.getByText(text).previousElementSibling?.textContent
    expect(label('Items Finished')).toBe('1')
    expect(label('Days Listened')).toBe('3')
    expect(label('Minutes Listening')).toBe('105')
  })

  it('StrictMode with no current library still loads the stats', async () => {
    useLibraryStore.setState({ currentLibraryId: null })
    setup('user', true)
    expect(await screen.findByText('Recent Book')).toBeInTheDocument()
  })

  it('daily chart: week total, daily average, best day and days in a row', async () => {
    setup()
    await screen.findByText('Recent Book')
    const value = (text: string) => screen.getByText(text).nextElementSibling?.textContent
    expect(value('Week Listening')).toBe('105')
    expect(value('Daily Average')).toBe('15')
    expect(value('Best Day')).toBe('60')
    // Yesterday counts, two days ago breaks the run; today is added because it has listening.
    expect(screen.getByText('in a row').previousElementSibling?.textContent).toBe('2')
  })

  it('heatmap counts the days listened in the last year', async () => {
    setup()
    expect(await screen.findByText(/3 days listened in the last year/i)).toBeInTheDocument()
  })

  it('user: year in review draws the 800×800 and 600×200 canvases from /api/me/stats/year/:year', async () => {
    const { user: u, requested } = setup('user')
    await screen.findByText('Recent Book')
    await u.click(screen.getByRole('button', { name: 'See Year in Review' }))
    await waitFor(() =>
      expect(sizes).toEqual(
        expect.arrayContaining([
          [YEAR_IN_REVIEW_CANVAS.width, YEAR_IN_REVIEW_CANVAS.height],
          [YEAR_IN_REVIEW_SHORT_CANVAS.width, YEAR_IN_REVIEW_SHORT_CANVAS.height]
        ])
      )
    )
    expect(YEAR_IN_REVIEW_CANVAS).toEqual({ width: 800, height: 800 })
    expect(YEAR_IN_REVIEW_SHORT_CANVAS).toEqual({ width: 600, height: 200 })
    expect(requested.every((r) => r.startsWith('me/'))).toBe(true)
    expect(await screen.findByRole('img', { name: 'Your Year in Review (1)' })).toHaveAttribute('src', 'data:image/png;base64,AAAA')
  })

  it('admin: also the server year in review; next variant redraws', async () => {
    const { user: u, requested } = setup('admin')
    await screen.findByText('Recent Book')
    await u.click(screen.getByRole('button', { name: 'See Year in Review' }))
    await waitFor(() => expect(requested.some((r) => r.startsWith('server/'))).toBe(true))
    expect(sizes.filter(([w]) => w === 800).length).toBeGreaterThanOrEqual(2)
    const [personal] = screen.getAllByRole('toolbar')
    await waitFor(() => expect(within(personal).getByRole('button', { name: 'Next' })).toBeEnabled())
    const before = requested.length
    await u.click(within(personal).getByRole('button', { name: 'Next' }))
    await waitFor(() => expect(requested.length).toBe(before + 1))
  })
})
