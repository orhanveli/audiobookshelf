import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Toaster } from '@/components/ui/shadcn/sonner'
import { toast } from './toast'

function toasts(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>('[data-sonner-toast]')).filter((t) => t.dataset.removed !== 'true')
}

describe('toast', () => {
  afterEach(() => act(() => void toast.dismiss()))

  it('shows one toast per id and updates it in place', async () => {
    render(createElement(Toaster))
    act(() => void toast.info('x', { id: 'a' }))
    expect(await screen.findByText('x')).toBeInTheDocument()

    act(() => void toast.update('a', { content: 'y', type: 'success' }))
    expect(await screen.findByText('y')).toBeInTheDocument()
    expect(screen.queryByText('x')).not.toBeInTheDocument()
    expect(toasts()).toHaveLength(1)
    expect(toasts()[0].querySelector('.Vue-Toastification__toast--success')).not.toBeNull()
  })

  it('update creates the toast when the id is not showing', async () => {
    render(createElement(Toaster))
    act(() => void toast.update('b', { content: 'created', type: 'warning', timeout: 20000 }))
    expect(await screen.findByText('created')).toBeInTheDocument()
    expect(toasts()[0].querySelector('.Vue-Toastification__toast--warning')).not.toBeNull()
  })

  it('dismiss removes the toast and calls onClose', async () => {
    const onClose = vi.fn()
    render(createElement(Toaster))
    act(() => void toast.error('gone', { id: 'a', onClose }))
    await screen.findByText('gone')
    act(() => void toast.dismiss('a'))
    await waitFor(() => expect(screen.queryByText('gone')).not.toBeInTheDocument())
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('returns a generated id, and a click closes the toast and calls onClick (legacy closeOnClick)', async () => {
    const onClick = vi.fn()
    render(createElement(Toaster))
    let id = ''
    act(() => void (id = toast.success('click me', { onClick })))
    expect(id).toEqual(expect.any(String))
    await userEvent.click(await screen.findByText('click me'))
    expect(onClick).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(screen.queryByText('click me')).not.toBeInTheDocument())
  })

  it('closeOnClick false keeps the toast on click', async () => {
    render(createElement(Toaster))
    act(() => void toast.error('stay', { timeout: false, closeOnClick: false, closeButton: false }))
    await userEvent.click(await screen.findByText('stay'))
    expect(screen.getByText('stay')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'close' })).not.toBeInTheDocument()
  })

  it('offsets the toaster like the legacy container: 1em + 4px from 600px up, 0 below (vue-toastification padding 0)', async () => {
    render(createElement(Toaster))
    act(() => void toast.info('placed'))
    await screen.findByText('placed')
    const toaster = document.querySelector<HTMLElement>('[data-sonner-toaster]')!
    expect(toaster.style.getPropertyValue('--offset-top')).toBe('calc(1em + 4px)')
    expect(toaster.style.getPropertyValue('--offset-right')).toBe('20px')
    expect(toaster.style.getPropertyValue('--mobile-offset-top')).toBe('0px')
    expect(toaster.style.getPropertyValue('--mobile-offset-right')).toBe('0px')
  })
})
