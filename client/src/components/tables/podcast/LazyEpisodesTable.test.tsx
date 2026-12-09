import { act, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw/http'
import { afterEach, describe, expect, test, vi } from 'vitest'
import type { PodcastEpisode, PodcastLibraryItem } from '@/api/types/library-item'
import type { MediaProgress } from '@/api/types/user'
import type { FilterSelectProps } from '@/components/controls/FilterSelect'
import type { SortSelectProps } from '@/components/controls/SortSelect'
import { routerBasePath } from '@/config'
import { bus } from '@/lib/bus'
import { useUiStore } from '@/stores/ui'
import { makeUser, signIn } from '@/test/app'
import { server } from '@/test/msw'
import { renderWithProviders } from '@/test/render'
import { filterSortEpisodes, LazyEpisodesTable } from './LazyEpisodesTable'

// Plain selects stand in for FilterSelect and SortSelect, so these tests drive the table's own filter and sort logic.
vi.mock('@/components/controls/FilterSelect', () => ({
  FilterSelect: ({ value, onChange, items }: FilterSelectProps) => (
    <select aria-label="filter" value={value} onChange={(e) => onChange(e.target.value)}>
      {items.map((i) => (
        <option key={i.value} value={i.value}>
          {i.text}
        </option>
      ))}
    </select>
  )
}))
vi.mock('@/components/controls/SortSelect', () => ({
  SortSelect: ({ value, onChange, descending, onDescendingChange, items }: SortSelectProps) => (
    <>
      <select aria-label="sort" value={value} onChange={(e) => onChange(e.target.value)}>
        {items.map((i) => (
          <option key={i.value} value={i.value}>
            {i.text}
          </option>
        ))}
      </select>
      <button onClick={() => onDescendingChange(!descending)}>toggle desc</button>
    </>
  )
}))

function episode(n: number, extra: Partial<PodcastEpisode> = {}): PodcastEpisode {
  return { libraryItemId: 'pi1', podcastId: 'p1', id: `e${n}`, index: n, season: null, episode: String(n), episodeType: null, title: `Episode ${n}`, subtitle: null, description: null, enclosure: null, guid: null, pubDate: null, chapters: [], audioFile: null, publishedAt: n * 1000, addedAt: 0, updatedAt: 0, duration: 60, ...extra }
}

function podcast(episodes: PodcastEpisode[]): PodcastLibraryItem {
  return {
    id: 'pi1',
    ino: '1',
    libraryId: 'lib1',
    folderId: 'f',
    path: '/p',
    relPath: 'p',
    isFile: false,
    mtimeMs: 0,
    ctimeMs: 0,
    birthtimeMs: 0,
    addedAt: 0,
    updatedAt: 0,
    isMissing: false,
    isInvalid: false,
    mediaType: 'podcast',
    media: {
      id: 'pod1',
      libraryItemId: 'pi1',
      coverPath: null,
      tags: [],
      autoDownloadEpisodes: false,
      autoDownloadSchedule: null,
      lastEpisodeCheck: 0,
      maxEpisodesToKeep: 0,
      maxNewEpisodesToDownload: 0,
      episodes,
      metadata: { title: 'Pod', author: 'Host', description: null, releaseDate: null, genres: [], feedUrl: null, imageUrl: null, itunesPageUrl: null, itunesId: null, itunesArtistId: null, explicit: false, language: null, type: null }
    }
  }
}

const progress = (episodeId: string, isFinished: boolean): MediaProgress => ({
  id: `mp-${episodeId}`,
  userId: 'root-id',
  libraryItemId: 'pi1',
  episodeId,
  mediaItemId: episodeId,
  mediaItemType: 'podcastEpisode',
  duration: 60,
  progress: isFinished ? 1 : 0.5,
  currentTime: 30,
  isFinished,
  hideFromContinueListening: false,
  ebookLocation: null,
  ebookProgress: null,
  lastUpdate: 0,
  startedAt: 0,
  finishedAt: null
})

const rowTitles = () => screen.queryAllByText(/^Episode \d+$/).map((el) => el.textContent)

function renderTable(episodes: PodcastEpisode[]) {
  // The table virtualises against the item page's scroll container.
  const result = renderWithProviders(
    <div id="item-page-wrapper">
      <LazyEpisodesTable libraryItem={podcast(episodes)} />
    </div>
  )
  return result
}

// A failed assertion must not leave fake timers on for the next test.
afterEach(() => vi.useRealTimers())

describe('LazyEpisodesTable', () => {
  test('filter (saved to localStorage), sort and search narrow the rows like legacy', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    signIn(makeUser('root', { mediaProgress: [progress('e1', true), progress('e2', false)] }))
    const { user } = renderTable([episode(1), episode(2), episode(3, { title: 'Episode 3', subtitle: 'Special guest' })])

    // Default filter "incomplete", sort pub date descending
    await screen.findByText('Episode 3')
    expect(rowTitles()).toEqual(['Episode 3', 'Episode 2'])
    expect(screen.getByText('2 / 3')).toBeInTheDocument()

    await user.selectOptions(screen.getByLabelText('filter'), 'complete')
    expect(rowTitles()).toEqual(['Episode 1'])
    await user.selectOptions(screen.getByLabelText('filter'), 'in_progress')
    expect(rowTitles()).toEqual(['Episode 2'])
    await user.selectOptions(screen.getByLabelText('filter'), 'all')
    expect(rowTitles()).toEqual(['Episode 3', 'Episode 2', 'Episode 1'])
    expect(localStorage.getItem('podcastEpisodesFilter')).toBe('all')

    await user.click(screen.getByText('toggle desc'))
    expect(rowTitles()).toEqual(['Episode 1', 'Episode 2', 'Episode 3'])
    expect(localStorage.getItem('podcastEpisodesSortBy')).toBe('publishedAt')

    await user.type(screen.getByPlaceholderText('Search episode..'), 'guest')
    await act(() => vi.advanceTimersByTimeAsync(750))
    expect(rowTitles()).toEqual(['Episode 3'])
    expect(screen.getByText('1 / 3')).toBeInTheDocument()
  })

  test('selecting rows shows the batch bar; mark finished batch-updates the selection', async () => {
    signIn(makeUser('root'))
    localStorage.setItem('podcastEpisodesFilter', 'all')
    const batch = vi.fn()
    server.use(
      http.patch(routerBasePath + '/api/me/progress/batch/update', async ({ request }) => {
        batch(await request.json())
        return HttpResponse.json({})
      })
    )
    const { user } = renderTable([episode(1), episode(2)])

    const checkboxes = await screen.findAllByLabelText('Select episode')
    await user.click(checkboxes[0])
    expect(screen.getByRole('button', { name: 'Remove 1 episode(s)' })).toBeInTheDocument()
    expect(screen.queryByLabelText('filter')).toBeNull()

    // The batch bar's button comes before the rows' own
    await user.click(screen.getAllByRole('button', { name: 'Mark as Finished' })[0])
    await waitFor(() => expect(batch).toHaveBeenCalledWith([{ libraryItemId: 'pi1', episodeId: 'e2', isFinished: true }]))
    // Cleared after success
    await waitFor(() => expect(screen.getByLabelText('filter')).toBeInTheDocument())
  })

  test('500 episodes render at most 30 row elements', async () => {
    signIn(makeUser('root'))
    localStorage.setItem('podcastEpisodesFilter', 'all')
    const { container } = renderTable(Array.from({ length: 500 }, (_, i) => episode(i + 1)))
    expect(await screen.findByText('500')).toBeInTheDocument()
    const rows = container.querySelectorAll('[data-episode-row]')
    expect(rows.length).toBeGreaterThan(0)
    expect(rows.length).toBeLessThanOrEqual(30)
  })

  test("a row's play queues the episodes after it, skipping finished ones but not the clicked one", async () => {
    signIn(makeUser('root', { mediaProgress: [progress('e2', true)] }))
    localStorage.setItem('podcastEpisodesFilter', 'all')
    const play = vi.fn()
    const off = bus.on('play-item', play)
    const { user } = renderTable([episode(1), episode(2), episode(3)])
    const playIn = async (title: string) => {
      const row = (await screen.findByText(title)).closest('[data-episode-row]') as HTMLElement
      await user.click(within(row).getByRole('button', { name: /^Play$/ }))
    }

    // Sorted e3, e2, e1; e2 is finished
    await playIn('Episode 3')
    expect(play.mock.calls[0][0]).toMatchObject({ libraryItemId: 'pi1', episodeId: 'e3' })
    expect(play.mock.calls[0][0].queueItems.map((q: { episodeId: string }) => q.episodeId)).toEqual(['e3', 'e1'])
    await playIn('Episode 2')
    expect(play.mock.calls[1][0].queueItems.map((q: { episodeId: string }) => q.episodeId)).toEqual(['e2', 'e1'])
    off()
  })

  test('edit stores the sorted episode ids and opens the episode modal', async () => {
    signIn(makeUser('root'))
    localStorage.setItem('podcastEpisodesFilter', 'all')
    const { user } = renderTable([episode(1), episode(2)])
    const row = (await screen.findByText('Episode 1')).closest('[data-episode-row]') as HTMLElement
    await user.click(within(row).getByText('edit'))
    expect(useUiStore.getState().episodeTableEpisodeIds).toEqual(['e2', 'e1'])
    expect(useUiStore.getState().modals.editEpisode?.episode.id).toBe('e1')
  })
})

test('filterSortEpisodes sorts season then episode number, missing pub dates as oldest', () => {
  const eps = [episode(1, { season: '2', episode: '1' }), episode(2, { season: '1', episode: '10' }), episode(3, { season: '1', episode: '2' })]
  expect(filterSortEpisodes(eps, null, 'pi1', 'all', 'season', false).map((e) => e.id)).toEqual(['e3', 'e2', 'e1'])
  const dated = [episode(1, { publishedAt: null }), episode(2)]
  // Newest first; no pub date sorts last (legacy compares String(Number.MAX_VALUE) numerically, as "1…")
  expect(filterSortEpisodes(dated, null, 'pi1', 'all', 'publishedAt', true).map((e) => e.id)).toEqual(['e2', 'e1'])
})
