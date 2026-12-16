import { fireEvent, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw/http'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import type { ServerSettings } from '@/api/types/server-settings'
import { apiPath, server } from '@/test/msw'
import { renderWithProviders } from '@/test/render'
import { CronExpressionBuilder } from './CronExpressionBuilder'

const session = { serverSettings: { dateFormat: 'MM/dd/yyyy', timeFormat: 'HH:mm' } as ServerSettings }

function Harness({ initial, onChange }: { initial: string | null; onChange: (v: string) => void }) {
  const [value, setValue] = useState(initial)
  return (
    <CronExpressionBuilder
      value={value}
      onChange={(v) => {
        onChange(v)
        setValue(v)
      }}
    />
  )
}

const presets: [string, string][] = [
  ['Every 12 hours', '0 */12 * * *'],
  ['Every 6 hours', '0 */6 * * *'],
  ['Every 2 hours', '0 */2 * * *'],
  ['Every hour', '0 * * * *'],
  ['Every 30 minutes', '*/30 * * * *'],
  ['Every 15 minutes', '*/15 * * * *']
]

const weekdaysWrapper = () => screen.getByText('Weekdays to run').nextElementSibling!.firstElementChild as HTMLElement

describe('CronExpressionBuilder', () => {
  it('each preset emits its legacy expression', async () => {
    const onChange = vi.fn()
    const { user } = renderWithProviders(<Harness initial="0 0 * * *" onChange={onChange} />, { session })
    for (const [text, expr] of presets) {
      await user.click(await screen.findByRole('button', { name: /^Interval: / }))
      await user.click(screen.getByRole('menuitem', { name: text }))
      expect(onChange).toHaveBeenLastCalledWith(expr)
      expect(screen.getByRole('button', { name: `Interval: ${text}` })).toBeInTheDocument()
    }
    await user.click(screen.getByRole('button', { name: /^Interval: / }))
    await user.click(screen.getByRole('menuitem', { name: 'Every day' }))
    expect(onChange).toHaveBeenLastCalledWith('0 0 * * *')
    expect(screen.getByText(/Next scheduled run:/)).toBeInTheDocument()
  })

  it('reads a daily expression into the hour and minute fields', async () => {
    renderWithProviders(<Harness initial="5 3 * * *" onChange={() => {}} />, { session })
    expect(await screen.findByRole('button', { name: 'Interval: Every day' })).toBeInTheDocument()
    expect(screen.getByLabelText('Hour')).toHaveValue(3)
    expect(screen.getByLabelText('Minute')).toHaveValue(5)
    expect(screen.getByText('day').parentElement).toHaveTextContent('Run every day at 3:05')
  })

  it('the custom fields build the legacy expression', async () => {
    const onChange = vi.fn()
    const { user } = renderWithProviders(<Harness initial={null} onChange={onChange} />, { session })
    expect(await screen.findByRole('button', { name: 'Interval: Custom daily/weekly' })).toBeInTheDocument()
    expect(screen.queryByLabelText('Hour')).not.toBeInTheDocument()

    await user.click(weekdaysWrapper())
    await user.click(screen.getByRole('option', { name: 'Wednesday' }))
    expect(onChange).toHaveBeenLastCalledWith('0 0 * * 3')
    await user.click(screen.getByRole('option', { name: 'Monday' }))
    expect(onChange).toHaveBeenLastCalledWith('0 0 * * 1,3')

    const hour = screen.getByLabelText('Hour')
    await user.clear(hour)
    await user.type(hour, '5')
    expect(onChange).toHaveBeenLastCalledWith('0 5 * * 1,3')
    const minute = screen.getByLabelText('Minute')
    await user.clear(minute)
    await user.type(minute, '7')
    expect(onChange).toHaveBeenLastCalledWith('7 5 * * 1,3')
    expect(screen.getByText('Monday, Wednesday').parentElement).toHaveTextContent('Run every Monday, Wednesday at 5:07')
  })

  it('all seven weekdays become *', async () => {
    const onChange = vi.fn()
    const { user } = renderWithProviders(<Harness initial="0 1 * * 0,1,2,3,4,5" onChange={onChange} />, { session })
    await screen.findByRole('button', { name: 'Interval: Custom daily/weekly' })
    await user.click(weekdaysWrapper())
    await user.click(screen.getByRole('option', { name: 'Saturday' }))
    expect(onChange).toHaveBeenLastCalledWith('0 1 * * *')
  })

  it('an out-of-range hour is clamped on blur', async () => {
    const onChange = vi.fn()
    const { user } = renderWithProviders(<Harness initial="0 1 * * *" onChange={onChange} />, { session })
    const hour = await screen.findByLabelText('Hour')
    await user.clear(hour)
    await user.type(hour, '30')
    expect(screen.getByText(/Invalid hour must be 0-23/)).toBeInTheDocument()
    fireEvent.blur(hour)
    expect(onChange).toHaveBeenLastCalledWith('0 23 * * *')
  })

  it('a non-schedule expression opens the advanced view, validated through the server', async () => {
    const posted: unknown[] = []
    server.use(
      http.post(apiPath('/api/validate-cron'), async ({ request }) => {
        const body = (await request.json()) as { expression: string }
        posted.push(body)
        return body.expression === '0 0 1 * *' ? new HttpResponse(null, { status: 200 }) : new HttpResponse('Invalid cron', { status: 400 })
      })
    )
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const onChange = vi.fn()
    const { user } = renderWithProviders(<Harness initial="0 0 1 * *" onChange={onChange} />, { session })
    const input = await screen.findByDisplayValue('0 0 1 * *')
    expect(screen.getByText('Valid cron expression')).toBeInTheDocument()

    await user.clear(input)
    await user.type(input, '0 0 2 * *')
    fireEvent.blur(input)
    await waitFor(() => expect(screen.getByText('Invalid cron')).toBeInTheDocument())
    expect(posted).toEqual([{ expression: '0 0 2 * *' }])
    expect(onChange).not.toHaveBeenCalled()
    expect(consoleError).toHaveBeenCalledWith('Invalid cron', expect.anything())

    await user.clear(input)
    await user.type(input, 'nope')
    fireEvent.blur(input)
    expect(await screen.findByText('Invalid cron expression')).toBeInTheDocument()
    expect(posted).toHaveLength(1)

    await user.clear(input)
    await user.type(input, '0 0 1 * *')
    fireEvent.blur(input)
    await waitFor(() => expect(onChange).toHaveBeenLastCalledWith('0 0 1 * *'))
    expect(posted).toHaveLength(2)
  })
})
