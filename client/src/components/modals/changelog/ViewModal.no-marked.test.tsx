import { screen } from '@testing-library/react'
import { expect, test, vi } from 'vitest'
import { renderWithProviders } from '@/test/render'
import { ViewModal } from './ViewModal'

// Neither the CommonJS export nor the global: the vendored build did not load.
vi.mock('@/vendor/marked/index.js', () => ({ marked: undefined }))

test('without marked the changelog shows as plain text and the failure is logged', async () => {
  const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
  const release = { name: 'v2.39.0', total: 23900, version: '2.39.0', major: 2, minor: 39, patch: 0, preRelease: null, pubdate: new Date('2026-01-01T00:00:00Z'), changelog: 'Some **bold** <b>fix</b>' }
  renderWithProviders(<ViewModal open onOpenChange={() => {}} versionData={{ hasUpdate: false, latestVersion: '2.39.0', githubTagUrl: '', currentVersion: '2.39.0', releasesToShow: [release] }} />)
  expect(await screen.findByText('Some **bold** <b>fix</b>')).toBeInTheDocument()
  expect(consoleError).toHaveBeenCalledTimes(1)
  expect(consoleError).toHaveBeenCalledWith('Changelog: the vendored marked build did not load; showing release notes as plain text')
})
