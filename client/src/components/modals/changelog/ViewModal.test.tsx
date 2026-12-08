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

// P4-R11: legacy injected the rendered release notes unsanitized.
test('strips script and event-handler payloads from the changelog', async () => {
  const payload = 'Fix <img src="x" onerror="alert(1)"> and <script>alert(2)</script> **ok** [link](javascript:alert(3))'
  const { baseElement } = renderWithProviders(<ViewModal open onOpenChange={() => {}} versionData={{ ...versionData, releasesToShow: [{ ...versionData.releasesToShow[0], changelog: payload }] }} />)
  expect((await screen.findByText('ok')).tagName).toBe('STRONG')
  const body = baseElement.querySelector('.custom-text')!
  expect(body.querySelector('script')).toBeNull()
  expect(body.querySelector('[onerror]')).toBeNull()
  expect(body.querySelector('img')?.getAttribute('src')).toBe('x')
  expect(body.querySelector('a')?.hasAttribute('href')).toBe(false)
})
