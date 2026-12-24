import { screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import { makeUser, signIn } from '@/test/app'
import { renderWithProviders } from '@/test/render'
import type { TrackWithAudioFile } from './AudioTracksTableRow'
import { TracksTable } from './TracksTable'

const meta = (filename: string) => ({ filename, ext: '.mp3', path: `/books/b/${filename}`, relPath: filename, size: 2048, mtimeMs: 0, ctimeMs: 0, birthtimeMs: 0 })
const audioFile = { index: 1, ino: 'i1', metadata: meta('a.mp3'), addedAt: 0, updatedAt: 0, duration: 61, bitRate: 64000, format: 'MP3', codec: 'mp3', channels: 2, channelLayout: 'stereo', mimeType: 'audio/mpeg', timeBase: '1/14112000', metaTags: {} }
const tracks = [
  { index: 1, startOffset: 0, duration: 61, title: 'a', contentUrl: '/a', mimeType: 'audio/mpeg', metadata: meta('a.mp3'), audioFile },
  // No audio file matches this track's path
  { index: 2, startOffset: 61, duration: 30, title: 'b', contentUrl: '/b', mimeType: 'audio/mpeg', metadata: meta('b.mp3') }
] as unknown as TrackWithAudioFile[]

const row = (filename: string) => screen.getByText(filename).closest('tr') as HTMLElement
const cells = (filename: string) => Array.from(row(filename).querySelectorAll('td')).map((td) => td.textContent)

async function openRowMenu(filename: string, user: ReturnType<typeof renderWithProviders>['user']) {
  await user.click(row(filename).querySelector('button[aria-label="More"]') as HTMLElement)
  return (await screen.findAllByRole('menuitem')).map((m) => m.textContent)
}

test('a track without a matching audio file shows an empty codec and a 0 bitrate, as legacy', async () => {
  signIn(makeUser('root'))
  const { user } = renderWithProviders(<TracksTable tracks={tracks} libraryItemId="li1" />)
  await user.click(await screen.findByText('Audio Tracks'))

  expect(cells('a.mp3').slice(0, 6)).toEqual(['1', 'a.mp3', 'mp3', '64 KB', '2.05 KB', '1:01'])
  expect(cells('b.mp3').slice(0, 6)).toEqual(['2', 'b.mp3', '', '0 Bytes', '2.05 KB', '0:30'])
})

test('More Info is for admins only', async () => {
  signIn(makeUser('root'))
  const root = renderWithProviders(<TracksTable tracks={tracks} libraryItemId="li1" />)
  await root.user.click(await screen.findByText('Audio Tracks'))
  expect(await openRowMenu('a.mp3', root.user)).toEqual(['Download', 'Delete', 'More Info'])
  root.unmount()

  signIn(makeUser('user'))
  const other = renderWithProviders(<TracksTable tracks={tracks} libraryItemId="li1" />)
  await other.user.click(await screen.findByText('Audio Tracks'))
  expect(await openRowMenu('a.mp3', other.user)).not.toContain('More Info')
})
