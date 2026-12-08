import { screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import type { VersionData } from '@/lib/version-check'
import { renderWithProviders } from '@/test/render'
import { ViewModal } from './ViewModal'

const versionData = {
  hasUpdate: true,
  latestVersion: '2.39.1',
  githubTagUrl: 'https://github.com/advplyr/audiobookshelf/releases/tag/v2.39.1',
  currentVersion: '2.39.0',
  releasesToShow: [{ name: 'v2.39.0', total: 23900, version: '2.39.0', major: 2, minor: 39, patch: 0, preRelease: null, pubdate: new Date('2026-01-01T00:00:00Z'), changelog: 'Some **bold** fix' }]
} satisfies VersionData

// The production build and vitest load the vendored marked UMD as CommonJS (no `globalThis.marked`).
test('renders each release changelog as markdown', async () => {
  renderWithProviders(<ViewModal open onOpenChange={() => {}} versionData={versionData} />)
  expect((await screen.findByText('bold')).tagName).toBe('STRONG')
})
