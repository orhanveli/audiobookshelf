import { fireEvent, render } from '@testing-library/react'
import { expect, test } from 'vitest'
import { PreviewCover } from './PreviewCover'

const link = (src: string) => {
  const { container } = render(<PreviewCover src={src} showOpenNewTab bookCoverAspectRatio={1} />)
  fireEvent.mouseOver(container.firstElementChild!)
  return container.querySelector('a')
}

test('hovering shows a link to a cover from the web', () => {
  expect(link('https://img.example/cover.jpg')).toHaveAttribute('href', 'https://img.example/cover.jpg')
  expect(link('http://img.example/cover.jpg')).toHaveAttribute('target', '_blank')
})

// Search results come from metadata providers, custom ones included.
test.each(['javascript:alert(1)', ' JavaScript:alert(1)', 'data:text/html,<script>alert(1)</script>', 'blob:http://localhost/x', 'file:///etc/passwd'])('no link for %s', (src) => {
  expect(link(src)).toBeNull()
})
