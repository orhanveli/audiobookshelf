import { act, screen, waitFor, within } from '@testing-library/react'
import { createRef, useState, type Ref } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { renderWithProviders } from '@/test/render'
import { MultiSelect, type ChipInputHandle } from './MultiSelect'

function Harness({ initial = [], items = [], onChange, handle }: { initial?: string[]; items?: string[]; onChange?: (v: string[]) => void; handle?: Ref<ChipInputHandle> }) {
  const [value, setValue] = useState<string[]>(initial)
  return (
    <MultiSelect
      ref={handle}
      label="Genres"
      value={value}
      items={items}
      onChange={(v) => {
        onChange?.(v)
        setValue(v)
      }}
    />
  )
}

const chips = () => Array.from(document.querySelectorAll('[data-chip]')).map((li) => li.textContent?.replace(/edit|close/g, '').trim())

describe('MultiSelect', () => {
  it('typing a value and Enter adds a chip', async () => {
    const onChange = vi.fn()
    const { user } = renderWithProviders(<Harness onChange={onChange} />)
    await user.type(await screen.findByLabelText('Genres'), 'a{Enter}')
    expect(chips()).toEqual(['a'])
    expect(onChange).toHaveBeenLastCalledWith(['a'])
    expect(screen.getByLabelText('Genres')).toHaveValue('')
  })

  it('a paste is split on ";" and deduplicated', async () => {
    const { user } = renderWithProviders(<Harness />)
    await user.click(await screen.findByLabelText('Genres'))
    await user.paste('a; b; a; c,d')
    await waitFor(() => expect(chips()).toEqual(['a', 'b', 'c,d']))
  })

  it('a paste skips values already selected, ignoring case', async () => {
    const { user } = renderWithProviders(<Harness initial={['a']} />)
    await user.click(await screen.findByLabelText('Genres'))
    await user.paste('A; b')
    await waitFor(() => expect(chips()).toEqual(['a', 'b']))
  })

  it('a paste of only selected values clears the input', async () => {
    const onChange = vi.fn()
    const { user } = renderWithProviders(<Harness initial={['a']} onChange={onChange} />)
    const input = await screen.findByLabelText('Genres')
    await user.click(input)
    await user.paste('A')
    await waitFor(() => expect(input).toHaveValue(''))
    expect(onChange).not.toHaveBeenCalled()
  })

  it('legacy compares pasted values with each other case-sensitively: "a; b; A" adds a, b and A', async () => {
    const { user } = renderWithProviders(<Harness />)
    await user.click(await screen.findByLabelText('Genres'))
    await user.paste('a; b; A')
    await waitFor(() => expect(chips()).toEqual(['a', 'b', 'A']))
  })

  it("a chip's close button removes it", async () => {
    const { user } = renderWithProviders(<Harness initial={['a', 'b']} />)
    await waitFor(() => expect(chips()).toEqual(['a', 'b']))
    const chip = document.querySelector<HTMLElement>('[data-chip]')!
    await user.click(within(chip).getByRole('button', { name: 'Remove' }))
    expect(chips()).toEqual(['b'])
  })

  it('a typed duplicate is ignored', async () => {
    const { user } = renderWithProviders(<Harness initial={['a']} />)
    await user.type(await screen.findByLabelText('Genres'), 'a{Enter}')
    expect(chips()).toEqual(['a'])
  })

  it('the menu lists items, filters by the text and toggles an item on click', async () => {
    const { user } = renderWithProviders(<Harness items={['Fantasy', 'Horror', 'Sci-Fi']} />)
    const input = await screen.findByLabelText('Genres')
    await user.click(input)
    expect(await screen.findAllByRole('option')).toHaveLength(3)
    // A click on the open input blurs it (legacy clickWrapper), so type without user.type's click.
    await user.keyboard('ho')
    await waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(1))
    await user.click(screen.getByRole('option', { name: 'Horror' }))
    expect(chips()).toEqual(['Horror'])
  })

  it('ArrowDown + Enter picks the highlighted menu item', async () => {
    const { user } = renderWithProviders(<Harness items={['Fantasy', 'Horror']} />)
    const input = await screen.findByLabelText('Genres')
    await user.click(input)
    await user.keyboard('{ArrowDown}{ArrowDown}{Enter}')
    expect(chips()).toEqual(['Horror'])
  })

  it('forceBlur commits the pending text synchronously, once, and blurs the input (legacy forceBlur)', async () => {
    const onChange = vi.fn()
    const handle = createRef<ChipInputHandle>()
    const { user } = renderWithProviders(<Harness onChange={onChange} handle={handle} items={['Horror']} />)
    const input = await screen.findByLabelText('Genres')
    await user.type(input, 'Drama')
    expect(handle.current?.isFocused).toBe(true)
    act(() => handle.current?.forceBlur())
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenLastCalledWith(['Drama'])
    expect(handle.current?.isFocused).toBe(false)
    expect(input).not.toHaveFocus()
    expect(input).toHaveValue('')
    // The input's own 50 ms blur commit has nothing left to add.
    await new Promise((r) => setTimeout(r, 80))
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(chips()).toEqual(['Drama'])
  })
})
