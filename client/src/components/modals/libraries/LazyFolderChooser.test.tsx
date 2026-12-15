import { screen } from '@testing-library/react'
import { http, HttpResponse } from 'msw/http'
import { afterEach, expect, test } from 'vitest'
import { setLanguageCode } from '@/lib/i18n'
import { apiPath, server } from '@/test/msw'
import { renderWithProviders } from '@/test/render'
import { LazyFolderChooser } from './LazyFolderChooser'

afterEach(async () => {
  await setLanguageCode('en-us') // the UI language is global state
})

test('the back button is named from the strings', async () => {
  server.use(http.get(apiPath('/api/filesystem'), () => HttpResponse.json({ posix: true, directories: [] })))
  await setLanguageCode('de')
  renderWithProviders(<LazyFolderChooser onBack={() => {}} onSelect={() => {}} />)
  expect(await screen.findByRole('button', { name: 'Zurück' })).toBeInTheDocument()
})
