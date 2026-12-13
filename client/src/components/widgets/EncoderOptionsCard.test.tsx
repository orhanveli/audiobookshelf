import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createRef } from 'react'
import { describe, expect, test } from 'vitest'
import { EncoderOptionsCard, type EncoderOptionsCardHandle } from './EncoderOptionsCard'

const track = (codec: string, bitRate: number, channels = 1) => ({ codec, bitRate, channels, channelLayout: channels === 1 ? 'mono' : 'stereo' })

function renderCard(tracks: ReturnType<typeof track>[]) {
  const ref = createRef<EncoderOptionsCardHandle>()
  const result = render(<EncoderOptionsCard ref={ref} audioTracks={tracks} />)
  return { ...result, ref, user: userEvent.setup() }
}

describe('EncoderOptionsCard', () => {
  test('presets: copy for an all-AAC book, bitrate rounded up to a preset, channels clamped to 1-2', () => {
    const { ref } = renderCard([track('aac', 40000), track('aac', 50000)])
    expect(ref.current?.getEncodingOptions()).toEqual({ codec: 'copy', bitrate: '64k', channels: 1 })
    expect(screen.getByText('45 KB/s')).toBeInTheDocument()
    expect(screen.getByText('1 (mono)', { selector: 'span' })).toBeInTheDocument()
  })

  test('mixed codecs pick AAC and show (mixed); a bitrate above 192k picks 192k', () => {
    const { ref } = renderCard([track('mp3', 320000, 2), track('aac', 320000, 2)])
    expect(ref.current?.getEncodingOptions()).toEqual({ codec: 'aac', bitrate: '192k', channels: 2 })
    expect(screen.getByText('(mixed)')).toBeInTheDocument()
  })

  test('a preset button changes the options', async () => {
    const { ref, user } = renderCard([track('mp3', 128000, 2)])
    await user.click(screen.getByRole('button', { name: 'OPUS' }))
    await user.click(screen.getByRole('button', { name: '32k' }))
    expect(ref.current?.getEncodingOptions()).toEqual({ codec: 'opus', bitrate: '32k', channels: 2 })
  })

  test('advanced: starts from localStorage, saves every edit there and wins over the presets', async () => {
    localStorage.setItem('embedMetadataBitrate', '96k')
    const { ref, user } = renderCard([track('mp3', 128000, 2)])
    await user.click(screen.getByRole('button', { name: 'Advanced' }))
    expect(screen.getByLabelText('Audio Bitrate (e.g. 128k)')).toHaveValue('96k')
    await user.clear(screen.getByLabelText('Audio Codec'))
    await user.type(screen.getByLabelText('Audio Codec'), 'mp3')
    expect(localStorage.getItem('embedMetadataCodec')).toBe('mp3')
    expect(ref.current?.getEncodingOptions()).toEqual({ codec: 'mp3', bitrate: '96k', channels: 2 })
  })
})
