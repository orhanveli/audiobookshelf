import { act, fireEvent, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { bus } from '@/lib/bus'
import { useUiStore } from '@/stores/ui'
import { renderWithProviders } from '@/test/render'
import { parseDescription, ViewEpisode } from './ViewEpisode'
import { makeEpisode, makePodcastItem } from './test-fixtures'

function open(overrides = {}) {
  const episode = makeEpisode('ep1', { title: 'Hello', duration: 125, audioFile: { metadata: { filename: 'hello.mp3', size: 2500000 } } as never, ...overrides })
  renderWithProviders(<ViewEpisode />)
  act(() => useUiStore.getState().openGlobalModal({ kind: 'viewEpisode', libraryItem: makePodcastItem([episode]), episode }))
}

describe('ViewEpisode', () => {
  it('shows the podcast, episode title, file name, size and duration', async () => {
    open()
    expect(await screen.findByRole('dialog', { name: 'Episode' })).toBeInTheDocument()
    expect(screen.getByText('The Show', { selector: 'p.text-base' })).toBeInTheDocument()
    expect(screen.getByText('Host')).toBeInTheDocument()
    expect(screen.getByText('Hello')).toBeInTheDocument()
    expect(screen.getByText('hello.mp3')).toBeInTheDocument()
    expect(screen.getByText('2.5 MB')).toBeInTheDocument()
    expect(screen.getByText('2 min')).toBeInTheDocument()
    expect(screen.getByText('No description')).toBeInTheDocument()
  })

  it('renders the show notes as HTML and a time marker click plays from that time', async () => {
    const play = vi.fn()
    const off = bus.on('play-item', play)
    open({ description: '<p>Intro</p><p>Chapter at 1:02:03 and <a href="#12:30">12:30</a></p>' })
    expect(await screen.findByText('Intro')).toBeInTheDocument()
    fireEvent.click(screen.getByText('1:02:03'))
    fireEvent.click(screen.getByText('12:30'))
    expect(play.mock.calls.map((c) => c[0])).toEqual([
      { episodeId: 'ep1', libraryItemId: 'li1', startTime: 3723 },
      { episodeId: 'ep1', libraryItemId: 'li1', startTime: 750 }
    ])
    off()
  })

  it('parseDescription is legacy: marker links and bare times become time-marker spans', () => {
    expect(() => parseDescription('<a href="#1:00">Intro</a>')).not.toThrow()
    expect(parseDescription('at 5:07')).toBe('at <span class="time-marker cursor-pointer text-blue-400 hover:text-blue-300" data-time="307">5:07</span>')
  })
})
